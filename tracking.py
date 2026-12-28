"""Authenticated carrier observations. Keep the booked trips immutable for billing."""

from datetime import datetime, timezone
from math import ceil

from scheduling import by_id, handoff_eta, hours, parts_by

STAGES = {
    "departed": "已发车",
    "moving": "运输中",
    "arrived": "已到站",
    "signed": "已签收",
}
INCIDENTS = {
    "设备故障": "capacity",
    "制冷故障": "cold",
    "道路封闭": "traffic",
    "铁路中断": "traffic",
    "机场停航": "traffic",
}


def _text(p, key, length=120):
    text = p.get(key, "")
    if not isinstance(text, str) or len(text) > length:
        raise ValueError("上报文本类型或长度有误")
    return text.strip()


def _sync_late(s, record, delay):
    """An ETA alert concerns the reported shipment. It never adds a second delay."""
    from core import resolve, uid

    previous = next(
        (
            e
            for e in s["events"]
            if e.get("trackingKey") == record["trackingKey"] and e["status"] == "active"
        ),
        None,
    )
    if delay <= 0:
        if previous:
            resolve(s, previous)
        return
    event = previous
    if not event:
        event = dict(
            id=uid("E"),
            name="在途追踪",
            type="traffic",
            kind="在途延误",
            target=record["leg"],
            trackingKey=record["trackingKey"],
            trackedOrder=record["order"],
            at=s["hour"],
            end=None,
            duration=0,
            destination="",
            status="active",
            affected=[record["order"]],
            resources=[record["leg"]],
        )
        s["events"].insert(0, event)
    event.update(
        value=delay,
        note=f"{record['order']} 第 {record['batch']} 批上报，本段预计晚到 {delay} 小时。到站或预计时间恢复后自动解除。",
    )
    record["events"].append(event["id"])


def report(s, p):
    """Called from core.operate under the same transaction and revision as normal edits."""
    from core import add_event, lookup, number, uid, view

    if (
        not s["plan"]
        or p.get("planId") != s["plan"]["id"]
        or p.get("scenario") != s["scenario"]
    ):
        raise ValueError("执行方案已变化，请刷新后重新选择班次")
    actor = _text(p, "actor")
    if not actor:
        raise ValueError("缺少已登录的上报账号")
    oid = _text(p, "order")
    raw = lookup(s, "orders", oid)
    live = view(s)
    order = lookup(live, "orders", oid)
    assigned = parts_by(s["plan"])[oid]
    if not assigned or order.get("cancel"):
        raise ValueError("请选择已批准且未取消的运输安排")
    batch = number(p.get("batch", 1), 1, len(assigned))
    part = assigned[batch - 1]
    rid = _text(p, "leg")
    if rid not in part["legs"]:
        raise ValueError("上报班次不在该批次的执行方案内")
    resource = lookup(live, "resources", rid)
    index = part["legs"].index(rid)
    last = index == len(part["legs"]) - 1
    final = last and not part.get("waiting") and resource["b"] == order["b"]
    old = part.get("tracking")
    stage = _text(p, "stage")
    if stage not in STAGES or (stage == "signed" and not final):
        raise ValueError("仅可在最终收货节点签收")
    start, end = part["times"][index]
    at = number(p.get("at", s["hour"]), 0, 2400000, False)
    if old:
        if old["stage"] == "signed":
            raise ValueError("本批已签收")
        if at < old["at"]:
            raise ValueError("上报时间早于上次进度，请核对")
        if old["stage"] == "arrived":
            if index != old["started"] and not (
                stage == "signed" and index == old["started"] - 1
            ):
                raise ValueError("请按已批准的接续班次上报")
        elif old["leg"] != rid or stage == "departed":
            raise ValueError("请先上报当前班次到站，再更新下一段")
    elif index != max(0, sum(a < s["hour"] for a, _ in part["times"]) - 1):
        raise ValueError("请从当前执行区段开始上报")
    new_leg = not old or old["leg"] != rid
    if at < start:
        raise ValueError("上报时间早于本段发车时间")
    if new_leg and (old or start >= s["hour"]):
        if old and resource.get("depart") is not None and old["at"] > start:
            raise ValueError("已错过固定班次，请先重新规划后续路线")
        if (
            resource.get("closed")
            or resource["pending"]
            or resource.get("cargoIssues")
            or order.get("hold")
            or order.get("allocationIssues")
            or (order["cold"] and not resource["cold"])
            or order.get("readyAt", 0) > at
        ):
            raise ValueError("班次暂不可发运，请复核运力、货物条件和单证")
    position = _text(p, "position")
    note = _text(p, "note", 500)
    coords = {}
    if p.get("lat") is not None or p.get("lon") is not None:
        coords = dict(
            lat=number(p.get("lat"), -90, 90, False),
            lon=number(p.get("lon"), -180, 180, False),
        )
    if stage == "moving" and not position and not coords:
        raise ValueError("请填写当前位置或经纬度")
    stopped = stage in ("arrived", "signed")
    if stopped:
        position = resource["b"]
        eta = at
    else:
        if not position:
            # Only the authorised tracking UI should display the exact coordinate pair.
            position = resource["a"] if not coords else "已回传定位"
        eta = p.get("eta")
        if eta is None:
            eta = max(
                at,
                (at if stage == "departed" else start) + hours(resource["t"])
                if new_leg
                else handoff_eta(old, resource),
            )
        eta = number(eta, at, 2400000, False)
    incident = _text(p, "incident")
    if incident and (stopped or incident not in INCIDENTS):
        raise ValueError("请选择有效的在途异常")
    if incident == "制冷故障" and not order["cold"]:
        raise ValueError("本单没有冷藏要求，请核对异常类型")
    modes = {"道路封闭": "公路", "铁路中断": "铁路", "机场停航": "航空"}
    if incident in modes and resource["mode"] != modes[incident]:
        raise ValueError("异常类型与该运输方式不符")
    reference = _text(p, "reference")
    if reference and any(
        r.get("reference") == reference for r in raw.get("trackingLog", [])
    ):
        raise ValueError("该订单已收到这条回传记录，请勿重复上报")
    record = dict(
        id=uid("T"),
        trackingKey=[oid, batch, rid],
        order=oid,
        batch=batch,
        leg=rid,
        started=index + 1,
        stage=stage,
        label=STAGES[stage],
        position=position,
        at=at,
        eta=eta,
        segmentHours=hours(resource["t"]),
        etaReported=not stopped
        and (
            p.get("eta") is not None or (not new_leg and old.get("etaReported", False))
        ),
        actor=actor,
        note=note,
        reference=reference,
        incident=incident,
        received=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        events=[],
        planId=s["plan"]["id"],
        **coords,
    )
    if incident:
        event = next(
            (
                e
                for e in s["events"]
                if e["status"] == "active"
                and e["kind"] == incident
                and e["target"] == rid
            ),
            None,
        )
        if not event:
            event = add_event(
                s,
                dict(
                    type=INCIDENTS[incident],
                    kind=incident,
                    target=rid,
                    duration=0,
                    note=f"{oid} 在途上报 · {position}。{note}",
                ),
            )
        record["events"].append(event["id"])
    _sync_late(s, record, 0 if stopped else ceil(eta - end))
    raw.setdefault("trackingLog", []).append(record)
    part["tracking"] = record
    if s.get("proposal"):
        s["proposal"]["stale"] = True
    return f"{actor} 上报 {oid} 第 {batch} 批 · {rid} {record['label']} · {position}"


def _estimate(s, rmap, part, order, issues):
    """Project the next handoff without rewriting the booked vehicle days or charges."""
    t = part.get("tracking")
    if not t:
        if part.get("waiting"):
            issues.append("待安排接续运输")
        return part["times"][-1][1], 0
    count = t["started"]
    if t["stage"] == "signed":
        return t["at"], 1
    arrived = t["stage"] == "arrived"
    eta = handoff_eta(t, rmap[t["leg"]])
    if not arrived and eta < s["hour"]:
        issues.append("已过预计到站时间，请核实位置")
    eta = max(eta, s["hour"])
    for j in range(count - int(not arrived), len(part["legs"])):
        r = rmap[part["legs"][j]]
        if r.get("closed") or r["pending"]:
            issues.append("服务停用或待确认")
        if order["cold"] and not r["cold"]:
            issues.append("冷链中断")
        issues.extend(r.get("cargoIssues", []))
        if j < count:
            continue
        start = part["times"][j][0]
        if r.get("depart") is not None and eta > start:
            issues.append("错过接续班次 " + r["id"])
        eta = max(start, eta) + hours(r["t"])
    if part.get("waiting"):
        issues.append("待安排接续运输")
    completed = count if arrived else count - 1
    progress = min(0.99, (completed + (0 if arrived else 0.5)) / len(part["legs"]))
    return eta, progress


def project(s):
    """Use observations for status, estimates for ETA. An elapsed timetable never signs a report."""
    approved = parts_by(s.get("plan"))
    rs = by_id(s["resources"])
    for order in s["orders"]:
        lines = approved[order["id"]]
        records = [p["tracking"] for p in lines if p.get("tracking")]
        if not records:
            continue
        latest = order["trackingLog"][-1]
        active = [r for r in records if r["stage"] != "signed"]
        signed = len(lines) == len(records) and not active
        current = (
            max(active, key=lambda r: (r["at"], r["received"])) if active else latest
        )
        issues = list(order["allocationIssues"])
        if order.get("hold"):
            issues.append(order["hold"])
        estimates = [_estimate(s, rs, part, order, issues) for part in lines]
        eta = max(x[0] for x in estimates)
        if eta > hours(order["t"]):
            issues.append("预计超期")
        if signed:
            issues = []
        missed = any(issue.startswith("错过接续班次") for issue in issues)
        order.update(
            location=current["position"],
            current=current["leg"]
            if current["stage"] in ("moving", "departed")
            else None,
            phase="delivered" if signed else "transit",
            eta=eta,
            tracking=dict(latest, handoffEta=handoff_eta(latest, rs[latest["leg"]])),
            missedConnection=missed,
            progress=round(
                sum(p["q"] * e[1] for p, e in zip(lines, estimates)) / order["q"], 4
            ),
            issues=list(dict.fromkeys(issues)),
        )
        order["risk"] = (
            0
            if signed
            else min(100, 35 * len(order["affected"]) + 65 * len(order["issues"]))
        )
        order["status"] = (
            "cancelled"
            if order.get("cancel")
            else "risk"
            if order["risk"]
            else order["phase"]
        )
