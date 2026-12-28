"""Read-only order planning and contiguous route section substitutions."""

from collections import Counter, defaultdict, deque
from collections.abc import Iterator
from math import ceil
from time import monotonic
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

import core
import route_risk
import route_tradeoffs
from cargo_limits import cargo_issues, external_occupancy, physical
from scheduling import NO_CAPACITY, by_id, handoff_eta, hours, parts_by, started
from tariffs import charge


router = APIRouter(prefix="/api/route-options", tags=["订单排线"])
ServiceId = Annotated[str, Field(min_length=1, max_length=96)]
Objective = Literal["cost", "fast", "stable"]
LABELS = {"cost": "费用最低", "fast": "时效优先", "stable": "减少改线"}


class RouteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    scenario: str = Field(min_length=1, max_length=100)
    rev: int = Field(ge=0)
    hour: float = Field(ge=0)
    order: ServiceId
    objective: Objective = "cost"
    via: list[ServiceId] = Field(default_factory=list, max_length=1200)
    avoid: list[ServiceId] = Field(default_factory=list, max_length=1200)
    station: str = Field(default="", max_length=4000)


class Shipment(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    q: int = Field(gt=0, le=100000)
    legs: list[ServiceId] = Field(min_length=1, max_length=1200)


class SegmentRequest(RouteRequest):
    parts: list[Shipment] = Field(min_length=1, max_length=500)
    batch: int = Field(ge=0)
    leg: int = Field(ge=0)
    endLeg: int | None = Field(
        default=None,
        ge=0,
        description="所选区间的最后一个区段，下标从 0 起，含末段。省略时仅替换起始段。",
    )
    includeSpans: bool = Field(
        default=False, description="选择单段时，同时列出可覆盖它的跨段直达班次。"
    )


def _state(body, request):
    s = core.state()
    if (s["scenario"], s["rev"], s["hour"]) != (body.scenario, body.rev, body.hour):
        raise HTTPException(409, "订单、运力或运输时间已更新，请刷新后再试。")
    if request.state.user["role"] == "maintainer" and s["scenario"] == "custom":
        raise HTTPException(403, "系统维护员仅可在内置样例中试算。")
    return s


def _context(s, oid):
    o = core.lookup(s, "orders", oid)
    prior = parts_by(s["plan"])[oid]
    if o.get("cancel"):
        raise ValueError("本单已取消，不再安排运输。")
    if o.get("phase") == "delivered":
        raise ValueError("本单已送达。")
    if o.get("lock"):
        raise ValueError("本单已锁定，请主管解除锁定后再规划。")
    if o.get("hold"):
        raise ValueError(str(o["hold"]) + "，请先处理异常。")
    if not any(started(p, s["hour"]) for p in prior):
        return o, []
    if len(prior) > 1:
        raise ValueError("已有批次发运，不能更改拆分运输安排。")
    part = prior[0]
    if part["q"] != o["q"]:
        raise ValueError("在途货量与订单不符，请核对已发运批次。")
    prefix = part["legs"][: started(part, s["hour"])]
    if core.lookup(s, "resources", prefix[-1])["b"] == o["b"]:
        raise ValueError("最后一段已启运，没有可改派的后续区段。")
    return o, prefix


def _manual(oid, parts, prefix_length):
    return [dict(order=oid, q=p["q"], legs=p["legs"][prefix_length:]) for p in parts]


def validate_choice(s, oid, parts):
    """Independently rebuild a proposed choice. Never trust client timing or charges."""
    order, prefix = _context(s, oid)
    if not isinstance(parts, list) or not 1 <= len(parts) <= 500:
        raise ValueError("请指定完整运输批次。")
    if len(parts) > 1 and (prefix or not order["split"]):
        raise ValueError("本单不允许拆分运输。")
    seen = set()
    services = by_id(s["resources"])
    count = 0
    for p in parts:
        if not isinstance(p, dict) or p.get("order", oid) != oid:
            raise ValueError("请仅选择本单的运输批次。")
        q, legs = p.get("q"), p.get("legs")
        if type(q) is not int or q <= 0 or not isinstance(legs, list) or not legs:
            raise ValueError("请核对批次箱数和运输区段。")
        if len(legs) > len(services) or any(
            not isinstance(rid, str) or rid not in services for rid in legs
        ):
            raise ValueError("运力编号不存在。")
        if tuple(legs) in seen or len(set(legs)) != len(legs):
            raise ValueError("运输批次或区段重复。")
        if len(legs) <= len(prefix) or legs[: len(prefix)] != prefix:
            raise ValueError("已启运区段必须保持原样，只能调整后续运输。")
        seen.add(tuple(legs))
        count += q
    if count != order["q"]:
        raise ValueError("各批次数量之和与订单箱数不符。")
    plan = core.preview(
        s, dict(orderIds=[oid], manual=_manual(oid, parts, len(prefix)))
    )
    if oid in plan["unassigned"] or oid not in plan["costs"]:
        raise ValueError("该方案不能完整履约。")
    return plan


def _option(plan, oid, prefix, label):
    parts = [p for p in plan["parts"] if p["order"] == oid]
    if not parts or oid in plan["unassigned"]:
        return None
    fees = {
        rid: shares[oid] / 100
        for rid, shares in plan["sharesCents"].items()
        if oid in shares
    }
    return dict(
        label=label,
        parts=parts,
        cost=plan["costs"][oid],
        total=plan["total"],
        delta=plan["delta"],
        arrival=max(p["times"][-1][1] for p in parts),
        manual=_manual(oid, parts, len(prefix)),
        optimal=plan["objective"] != "manual" and plan["optimal"],
        fees=fees,
    )


def _response(s, oid, prefix, options, issues, segment=False):
    for i, opt in enumerate(options, 1):
        opt["id"] = ("s" if segment else "r") + str(i)
    evidence = route_risk.evidence_for(s, oid, options) if options else []
    comparisons = {}
    if not segment and options:
        deadline = hours(core.lookup(s, "orders", oid)["t"])
        comparisons = route_tradeoffs.by_base(options, deadline, evidence)
    return dict(
        order=oid,
        rev=s["rev"],
        hour=s["hour"],
        prefix=len(prefix),
        options=options,
        issues=list(dict.fromkeys(issues))[:5],
        evidence=evidence,
        tradeoffsByBase=comparisons,
        tradeoffs=comparisons.get("r1", []),
    )


def _constraints(s, body, order, prefix):
    if set(body.avoid).intersection(body.via):
        raise ValueError("同一班次不能既要求必经又要求避开。")
    ids = by_id(s["resources"])
    if any(rid not in ids for rid in body.avoid + body.via):
        raise ValueError("指定的班次不存在，请重新选择。")
    if set(body.avoid).intersection(prefix):
        raise ValueError("无法避开已经发运的班次。")
    if body.station in (order["a"], order["b"]):
        raise ValueError("中转节点须与起终点不同。")
    if body.station and not any(r["b"] == body.station for r in ids.values()):
        raise ValueError("指定中转节点不存在，请重新选择。")
    return dict(
        orderIds=[order["id"]],
        objective=body.objective,
        via=[rid for rid in body.via if rid not in prefix],
        avoid=body.avoid,
        station=body.station,
    )


def _retained(s, oid):
    """Keep a current saved choice visible only if it can still be executed."""
    proposal = s.get("proposal") or {}
    plan = s.get("plan") or {}
    current = (
        proposal.get("orderIds") == [oid]
        and not proposal.get("stale")
        and proposal.get("createdAt") == s["hour"]
        and proposal.get("baseId") == plan.get("id")
    )
    for source, label in (
        (proposal if current else {}, "待审方案"),
        (plan, "已批准方案"),
    ):
        parts = parts_by(source)[oid]
        if not parts or oid in source.get("unassigned", ()):
            continue
        try:
            return validate_choice(s, oid, parts), label
        except ValueError:
            continue
    return None


def _business_time(hour):
    day, rest = divmod(hour, 24)
    return f"D+{day} {rest:02d}:00" if rest else f"D+{day}"


def _explain(s, order, prefix, body):
    issues = []
    origin = core.lookup(s, "resources", prefix[-1])["b"] if prefix else order["a"]
    if not any(r["a"] == origin for r in s["resources"]):
        issues.append(f"尚无从{origin}出发的班次。")
    if not any(r["b"] == order["b"] for r in s["resources"]):
        issues.append(f"尚无到达{order['b']}的班次。")
    if body.via or body.avoid or body.station:
        issues.append("指定条件下没有可行方案，可取消必经或避开限制。")
    if not issues and not prefix:
        paths = core.candidates(s, order["id"])
        if not paths:
            issues.append("现有班次无法连接提货地与收货地。")
        if any(p["pending"] and not p["issues"] for p in paths):
            issues.append("存在待确认运力，核实班次后可重新计算。")
        reasons = Counter(issue for p in paths for issue in p["issues"])
        late = [p for p in paths if not p["pending"] and p["issues"] == ["超期"]]
        if late:
            times = min(late, key=lambda p: p["times"][-1][1])["times"]
            issues.append(
                f"已确认班次中，最快的整单路线在 {_business_time(times[0][0])} 发车，"
                f"{_business_time(times[-1][1])} 送达，超过订单交期 {_business_time(hours(order['t']))}。"
            )
            del reasons["超期"]
        issues.extend(name for name, count in reasons.most_common(3))
    if not issues:
        issues.append("没有可按时送达的完整运力，请检查剩余容量、交期和接续时间。")
    if core.no_capacity(s, order["id"], body.model_dump()):
        issues.insert(0, NO_CAPACITY)
    return issues


def _alternative_segment(s, plans, body):
    """Try a different departure on the longest changeable leg before minor variants."""
    services = by_id(s["resources"])
    used = {rid for opt in plans for part in opt["manual"] for rid in part["legs"]}
    unused = {
        (r["a"], r["b"])
        for rid, r in services.items()
        if rid not in used
        and rid not in body.avoid
        and not (r["pending"] or external_occupancy(r) or r.get("closed"))
    }
    for rid in sorted(plans[0]["manual"][0]["legs"], key=lambda j: -services[j]["t"]):
        r = services[rid]
        lane = r["a"], r["b"]
        if lane in unused:
            prior = [j for j in used if (services[j]["a"], services[j]["b"]) == lane]
            if set(prior).isdisjoint(body.via):
                return prior
    return []


@router.post("")
def options(body: RouteRequest, request: Request):
    return options_for(_state(body, request), body)


@router.post("/tradeoffs")
def tradeoffs(body: route_risk.Comparison, request: Request):
    """Re-price manual changes even if the user has no model connection."""
    s = _state(body, request)
    checked = route_risk.verified_choices(s, body)
    return dict(rev=body.rev, hour=body.hour, tradeoffsByBase=checked.tradeoffs)


def options_for(s, body: RouteRequest):
    """Compute complete choices against an already authorized workspace snapshot."""
    oid = body.order
    try:
        order, prefix = _context(s, oid)
        payload = _constraints(s, body, order, prefix)
    except ValueError as exc:
        return _response(s, oid, [], [], [str(exc)])
    plans = []
    seen = set()
    deadline = monotonic() + 18

    def add(plan, label):
        choice = _option(plan, oid, prefix, label)
        if not choice:
            return False
        signature = tuple(sorted((tuple(p["legs"]), p["q"]) for p in choice["parts"]))
        if signature in seen:
            return False
        if not plan["optimal"]:
            choice["label"] = "可行方案"
        elif label == LABELS["cost"] and any(
            len(plan["sharesCents"][rid]) > 1 for rid in choice["fees"]
        ):
            choice["label"] = "合运成本优先"
        seen.add(signature)
        plans.append(choice)
        return True

    def solve(label, *, objective=body.objective, excluded=(), avoid=()):
        remaining = deadline - monotonic()
        if remaining <= 0:
            return False
        params = dict(payload, objective=objective, avoid=[*payload["avoid"], *avoid])
        return add(
            core.preview(s, params, excluded_paths=excluded, seconds=remaining), label
        )

    primary = core.preview(s, payload)
    add(primary, LABELS[body.objective])
    if not (body.via or body.avoid or body.station):
        retained = _retained(s, oid)
        if retained:
            add(*retained)
    if not primary["optimal"]:
        return _response(s, oid, prefix, plans, ["在本次计算时间内尚未确认最优方案。"])
    if not plans:
        return _response(s, oid, prefix, [], _explain(s, order, prefix, body))
    if primary["paths"] <= 1:
        return _response(s, oid, prefix, plans, [])
    # Keep the exact solver's primary answer. Seek only a small number of complete,
    # distinct alternatives, never publish the graph search's rejected paths.
    for other in ("cost", "fast"):
        if len(plans) < 3 and other != body.objective:
            solve(LABELS[other], objective=other)
    # A route between cheapest and fastest can have a much better exchange
    # rate than either extreme. Search with *tighter* delivery windows only.
    # The approved order, original deadline and all other constraints survive.
    if len(plans) == 2 and primary["paths"] >= 3:
        early, late = sorted(plans, key=lambda row: row["arrival"])
        lo, hi = early["arrival"], late["arrival"]
        if hi - lo > 1 and early["cost"] > late["cost"]:
            boundary = lo + 1 if plans[0] is early else hi - 1
            middle = []
            for cutoff in dict.fromkeys((boundary, (lo + hi) // 2)):
                remaining = deadline - monotonic()
                if remaining <= 0:
                    break
                params = dict(payload, objective="cost", overrides={oid: dict(t=cutoff / 24)})
                plan = core.preview(s, params, seconds=remaining)
                opt = _option(plan, oid, prefix, "兼顾费用与时效")
                if opt and lo < opt["arrival"] < hi and opt["cost"] < early["cost"]:
                    middle.append((plan, opt))
            alternatives = [plans[0], *(row for _, row in middle)]
            advice = route_tradeoffs.compare(alternatives, hours(order["t"]))
            if advice:
                picked = middle[advice[0]["ordinal"] - 2]
                add(picked[0], picked[1]["label"])
    if len(plans) == 2 and primary["paths"] >= 3 and not order["split"]:
        avoid = _alternative_segment(s, plans, body)
        if avoid:
            solve("另选班次", objective="cost", avoid=avoid)
    while len(plans) < 3:
        excluded = [p["legs"] for option in plans for p in option["manual"]]
        if not solve("备选路线", objective="cost", excluded=excluded):
            break
    if len(plans) < 3 and len(plans[0]["parts"]) > 1:
        used = dict.fromkeys(rid for part in plans[0]["manual"] for rid in part["legs"])
        for rid in list(used)[:4]:
            if len(plans) >= 3:
                break
            if rid not in body.via:
                solve("备选配载", objective="cost", avoid=[rid])
    return _response(s, oid, prefix, plans, [])


def _can_carry(r, order, q, avoid):
    """Prune individually unsuitable services before full reservation checks."""
    return not (
        r["id"] in avoid
        or r.get("closed")
        or r["pending"]
        or external_occupancy(r)
        or (order["cold"] and not r["cold"])
        or (not physical(r) and r["q"] < q)
        or cargo_issues(order, r, q)
    )


def _shortcuts(services, order, part, leg, fixed, avoid):
    """Match available direct services to spans containing the selected leg."""
    # A validated path never visits the same stop twice. Scan the inventory
    # once instead of solving every pair of stops or every possible path.
    legs = part["legs"]
    stops = {services[rid]["a"]: i for i, rid in enumerate(legs)}
    stops[services[legs[-1]]["b"]] = len(legs)
    choices = []
    for r in services.values():
        first = stops.get(r["a"], -1)
        last = stops.get(r["b"], 0) - 1
        if not (fixed <= first <= leg <= last and first < last):
            continue
        if not _can_carry(r, order, part["q"], avoid):
            continue
        group = 0 if first == leg else 1 if last == leg else 2
        choices.append((group, first, last, [r["id"]]))
    return sorted(choices, key=lambda x: x[0])


def _replacements(s, services, order, part, leg, last, avoid) -> Iterator[list[str]]:
    """Find paths between the two boundary stops while freezing the outside legs."""
    legs = part["legs"]
    old = legs[leg : last + 1]
    origin, destination = services[old[0]]["a"], services[old[-1]]["b"]
    prior_stops = {services[rid]["b"] for rid in old[:-1]}
    frozen = {services[rid]["a"] for rid in legs[:leg]}
    frozen.update(services[rid]["b"] for rid in legs[last + 1 :])
    start = max(ceil(s["hour"]), ceil(order.get("readyAt", 0)))
    if leg:
        tracking = part.get("tracking")
        if tracking and tracking["started"] == leg:
            start = max(start, ceil(handoff_eta(tracking, services[legs[leg - 1]])))
        else:
            start = max(start, part["times"][leg - 1][1])
    latest = hours(order["t"])
    # Propagate the deadline through unchanged downstream services before search.
    for rid in reversed(legs[last + 1 :]):
        r = services[rid]
        latest -= hours(r["t"])
        if r.get("depart") is not None:
            latest = min(latest, hours(r["depart"]))
    graph = defaultdict(list)
    for r in services.values():
        if (
            r["a"] in frozen
            or r["b"] in frozen
            or r["b"] == origin
            or r["a"] == destination
            or not _can_carry(r, order, part["q"], avoid)
        ):
            continue
        graph[r["a"]].append(r)
    for group in graph.values():
        group.sort(
            key=lambda r: (
                r["b"] != destination,
                r["b"] in prior_stops,
                charge(r, part["q"], hours(r["t"])),
                r["t"],
                r["id"],
            )
        )
    # Bound exploratory detours independently of the solver's primary recommendation.
    queue = deque([(origin, start, [], {origin})])
    visits = 0
    while queue:
        at, ready, links, visited = queue.popleft()
        for r in graph[at]:
            visits += 1
            if visits > 20000:
                return
            if r["b"] in visited:
                continue
            depart = hours(r["depart"]) if r.get("depart") is not None else ready
            end = depart + hours(r["t"])
            if depart < ready or end > latest:
                continue
            path = links + [r["id"]]
            if r["b"] == destination:
                if path != old:
                    yield path
            else:
                queue.append((r["b"], end, path, visited | {r["b"]}))


@router.post("/segment")
def segment(body: SegmentRequest, request: Request):
    s = _state(body, request)
    oid = body.order
    try:
        order, prefix = _context(s, oid)
    except ValueError as exc:
        return _response(s, oid, [], [], [str(exc)], True)
    parts = [p.model_dump() for p in body.parts]
    batch, leg = body.batch, body.leg
    last = body.endLeg if body.endLeg is not None else leg
    if batch >= len(parts) or last < leg or last >= len(parts[batch]["legs"]):
        raise HTTPException(400, "请选择有效的运输区段。")
    if leg < len(prefix):
        return _response(s, oid, prefix, [], ["该区段已经发运，请选择后续区段。"], True)
    base = validate_choice(s, oid, parts)
    checked = [p for p in base["parts"] if p["order"] == oid]
    _constraints(s, body, order, prefix)
    services = by_id(s["resources"])
    avoid, via = set(body.avoid), set(body.via)
    current = checked[batch]

    def substitute(first, end, path):
        updated = [dict(p) for p in parts]
        legs = updated[batch]["legs"]
        updated[batch]["legs"] = legs[:first] + path + legs[end + 1 :]
        if any(
            not via.issubset(p["legs"])
            or avoid.intersection(p["legs"])
            or (
                body.station
                and not any(services[r]["b"] == body.station for r in p["legs"])
            )
            for p in updated
        ):
            return None
        try:
            candidate = validate_choice(s, oid, updated)
        except ValueError:
            return None
        option = _option(
            candidate,
            oid,
            prefix,
            "换乘" if len(path) > 1 else services[path[0]]["mode"],
        )
        option.update(leg=first, endLeg=end, replacement=path)
        return option

    def rank(group, option):
        cost, arrival = option["total"], option["arrival"]
        return (
            (group, arrival, cost)
            if body.objective == "fast"
            else (group, cost, arrival)
        )

    shortcuts = []
    if body.includeSpans and leg == last:
        for i, (group, first, end, path) in enumerate(
            _shortcuts(services, order, current, leg, len(prefix), avoid)
        ):
            if i >= 500 or len(shortcuts) >= 24:
                break
            option = substitute(first, end, path)
            if option:
                shortcuts.append((rank(group, option), option))

    selected = []
    old_stops = {services[rid]["b"] for rid in current["legs"][leg:last]}
    for index, path in enumerate(
        _replacements(s, services, order, current, leg, last, avoid)
    ):
        if index >= 500 or len(selected) >= 24:
            break
        option = substitute(leg, last, path)
        if option:
            # For an explicit range put shortcuts and new transfer points first.
            # Keep the original cost/time ordering for single-leg replacements.
            group = 0
            if old_stops and len(path) > 1:
                group = (
                    2 if any(services[r]["b"] in old_stops for r in path[:-1]) else 1
                )
            selected.append((rank(group, option), option))
    shortcuts.sort(key=lambda x: x[0])
    selected.sort(key=lambda x: x[0])
    # Preserve a place for local substitutions even on dense corridors.
    slots = 24 - min(8, len(selected))
    result = [opt for _, opt in (shortcuts[:slots] + selected)[:24]]
    return _response(
        s,
        oid,
        prefix,
        result,
        [] if result else ["没有其他能按时接续并满足本单要求的运力。"],
        True,
    )
