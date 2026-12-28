"""Compare two detached executions of one raw business snapshot, without writing to it."""

from collections import defaultdict
from copy import deepcopy

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

import core
from scheduling import by_id, hours, parts_by
from simulation import TYPES
from storage import transaction

router = APIRouter()


class Risk(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    type: str = Field(min_length=1, max_length=40)
    kind: str = Field(min_length=1, max_length=40)
    target: str = Field(min_length=1, max_length=4000)
    value: int = Field(ge=-95, le=9999)
    offset: int = Field(ge=0, le=719)
    duration: int = Field(ge=0, le=720)
    destination: str = Field(default="", max_length=4000)
    kgPerBox: float | None = None
    m3PerBox: float | None = None
    note: str = Field(default="", max_length=500)


class Scenario(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    scenario: str = Field(min_length=1, max_length=100)
    rev: int = Field(ge=0)
    hour: float = Field(ge=0)
    hours: int = Field(ge=1, le=720)
    events: list[Risk] = Field(min_length=1, max_length=6)


@router.post("/api/risk-sandbox")
def sandbox(body: Scenario, request: Request):
    # Load unprojected records once, so active overlays are applied exactly once.
    with transaction() as db:
        name, rev = db.active()
        if (name, rev) != (body.scenario, body.rev):
            raise HTTPException(409, "工作区或运输方案已更新，请刷新后重新推演。")
        if request.state.user["role"] == "maintainer" and name == "custom":
            raise HTTPException(403, "系统维护员仅可在内置样例中推演。")
        raw = db.load(name)
        if raw["hour"] != body.hour:
            raise HTTPException(409, "运输时间已变化，请刷新后重新推演。")
    return compare(raw, body)


def _checkpoints(raw, body):
    """Compare both branches at identical event boundaries, including pre-existing incidents."""
    start = raw["hour"]
    end = start + body.hours
    times = {start, end}
    inject = defaultdict(list)
    for i, risk in enumerate(body.events):
        if risk.offset >= body.hours:
            raise ValueError(f"第 {i + 1} 项风险应在推演结束前发生。")
        at = start + risk.offset
        inject[at].append(i)
        times.update((at, min(end, at + risk.duration)))
    for event in raw["events"]:
        if event["status"] in ("active", "scheduled"):
            for t in (event["at"], event.get("end")):
                if t is not None and start < t < end:
                    times.add(t)
    if len(times) > 64:
        raise ValueError("所选时段的事件变化过多，请缩短观察时间。")
    return sorted(times), inject


def _exposure(event, routes):
    """A temporary disruption that ends before a service departs does not reach its cargo."""
    if not event["end"] or TYPES[event["type"]]["scope"] == "order":
        return event["affected"]
    targets = set(event["resources"])

    def overlaps(part):
        report = part.get("tracking")
        for leg, rid in enumerate(part["legs"]):
            if rid not in targets:
                continue
            start, end = part["times"][leg]
            if report and leg < report["started"]:
                if leg == report["started"] - 1 and report["stage"] in (
                    "moving",
                    "departed",
                ):
                    return True
            elif start < event["end"] and (report or end > event["at"]):
                return True
        return False

    return [
        oid
        for oid in event["affected"]
        if oid == event.get("rushId") or any(overlaps(part) for part in routes[oid])
    ]


def _project(branch):
    s = core.view(branch)
    # Once an unreported trip has incurred a delay, its amended schedule still
    # applies even if the disruption has ended. Observed shipments use the
    # tracking engine's ETA instead, which may legitimately precede the plan.
    orders = by_id(s["orders"])
    for p in (s["plan"] or {}).get("parts", []):
        order = orders[p["order"]]
        if not order.get("tracking") and order["eta"] < p["times"][-1][1]:
            order["eta"] = p["times"][-1][1]
            if order["eta"] > hours(order["t"]) and "预计超期" not in order["issues"]:
                order["issues"].append("预计超期")
    return s


def _status(order):
    if not order:  # An urgent order exists only in the stressed branch.
        return dict(eta=None, phase="pending", issues=[], risk=0, deadline=None)
    issues = order["issues"]
    disrupted = any(
        issue not in ("预计超期", "已过预计到站时间，请核实位置", "仍未发运，已到交期")
        for issue in issues
    )
    return dict(
        eta=None if disrupted else order.get("eta"),
        phase="cancelled" if order.get("cancel") else order["phase"],
        issues=issues,
        risk=order["risk"],
        deadline=hours(order["t"]),
    )


def _late(state):
    if "已取消" in state["issues"]:
        return False
    return (
        state["eta"] is not None and state["eta"] > state["deadline"]
    ) or "仍未发运，已到交期" in state["issues"]


def _measure(row, before, after, hour):
    old, new = _status(before), _status(after)
    delay = None
    if old["eta"] is not None and new["eta"] is not None:
        delay = max(0, round(new["eta"] - old["eta"], 6))
    blocked = (old["eta"] is not None and new["eta"] is None) or (
        not before and not after.get("cancel")
    )
    late = _late(new) and not _late(old)
    reasons = [x for x in new["issues"] if x not in old["issues"]]
    if not before:
        reasons.insert(0, "新增紧急订单，待安排运力")
    elif blocked and not reasons:
        reasons.append("原运输安排中断，需重新安排")
    if delay:
        reasons.append(f"预计晚到 {delay:g} 小时")
    if late and "预计超期" not in reasons:
        reasons.append("新增交期风险")
    severity = (blocked, late, delay or 0, new["risk"] - old["risk"])
    if "peak" not in row or severity > row["peak"]:
        row.update(
            peak=severity,
            worst=dict(new, hour=hour),
            reason="、".join(reasons) or "涉及该订单，尚未发现新增时效或履约问题",
        )
    row.update(
        before=old,
        after=new,
        blocked=row.get("blocked", False) or blocked,
        newLate=row.get("newLate", False) or late,
        delay=max(row.get("delay") or 0, delay)
        if delay is not None
        else row.get("delay"),
    )


def _counts(rows):
    return dict(
        affected=len(rows),
        delayed=sum(bool(r["delay"]) for r in rows),
        newLate=sum(r["newLate"] for r in rows),
        blocked=sum(r["blocked"] for r in rows),
    )


def compare(raw, body):
    times, inject = _checkpoints(raw, body)
    baseline, stressed = deepcopy(raw), deepcopy(raw)
    timeline, events, orders = [], [None] * len(body.events), {}
    for t in times:
        if t > raw["hour"]:
            for branch in (baseline, stressed):
                core.advance(branch, t - branch["hour"])
        inserted = {}
        for i in inject[t]:
            params = body.events[i].model_dump(exclude={"offset"}, exclude_none=True)
            try:
                inserted[i] = core.add_event(stressed, params)["id"]
            except ValueError as exc:
                raise ValueError(f"第 {i + 1} 项风险，{exc}") from exc
        scenario = _project(stressed)
        current = by_id(scenario["orders"])
        if inserted:
            impacts = by_id(scenario["events"])
            routes = parts_by(scenario["plan"])
            for i, eid in inserted.items():
                event = impacts[eid]
                ids = _exposure(event, routes)
                events[i] = dict(
                    type=event["type"],
                    kind=event["kind"],
                    target=event["target"],
                    at=event["at"],
                    end=event["end"],
                    affected=ids,
                    resources=event["resources"],
                )
                for oid in ids:
                    o = current[oid]
                    orders.setdefault(
                        oid, dict(id=oid, name=o["name"], a=o["a"], b=o["b"], events=[])
                    )["events"].append(i)
        normal = by_id(_project(baseline)["orders"])
        for oid, row in orders.items():
            _measure(row, normal.get(oid), current[oid], t)
        timeline.append(dict(hour=t, **_counts(orders.values())))

    rows = sorted(orders.values(), key=lambda r: r["peak"], reverse=True)
    for row in rows:
        row.pop("peak")
    services = {rid for e in events for rid in e["resources"]}
    return dict(
        scenario=body.scenario,
        rev=body.rev,
        start=times[0],
        end=times[-1],
        summary=dict(resources=len(services), **_counts(rows)),
        events=events,
        orders=rows,
        timeline=timeline,
    )
