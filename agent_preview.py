"""Read-only comparisons for confirmation cards, based on the same two snapshots as the ticket."""

from ai_tools import event_effect
from scheduling import by_id, hours, parts_by
from simulation import TYPES


OBJECTIVES = {"cost": "费用最低", "fast": "尽快送达", "stable": "减少改线", "manual": "手动安排"}
PHASES = {
    "planned": "已调度",
    "pending": "待调度",
    "transit": "在途",
    "delivered": "已送达",
    "cancelled": "已取消",
}


def _route(parts):
    return [
        f"{p['q']}箱 " + " → ".join(p["legs"]) + ("（待接续）" if p.get("waiting") else "")
        for p in parts
    ] or "未安排"


def _times(parts):
    return [
        f"{_moment(p['times'][0][0])} → {_moment(p['times'][-1][1])}"
        for p in parts
        if p.get("times")
    ]


def _moment(hour):
    days, minutes = divmod(round(hour * 60), 1440)
    return f"D+{days} {minutes // 60:02d}:{minutes % 60:02d}"


def plan_rows(s, plan, payload, change, detail, labels):
    # The comparison base is the approved allocation. A pending proposal is
    # replaced separately and its "changed" list is relative to a different run.
    old = s.get("plan") or {}
    previous, current = parts_by(old), parts_by(plan)
    scope = plan.get("orderIds", [])
    orders = by_id(s["orders"])
    selected = "全部订单" if payload.get("allOrders") else "选中订单"

    def next_status(oid):
        order = orders[oid]
        if order.get("cancel") or order["phase"] == "delivered":
            return phase(order)
        if oid in plan["unassigned"]:
            return "待安排接续" if current[oid] else "待安排"
        if order["phase"] == "transit":
            return "在途 · 调整后续" if previous[oid] != current[oid] else "在途"
        return "已安排"

    if scope:
        change(
            selected,
            [f"{oid}（{phase(orders[oid])}）" for oid in scope],
            [f"{oid}（{next_status(oid)}）" for oid in scope],
        )
    change(
        "优化目标",
        OBJECTIVES.get(old.get("objective"), "未记录" if old else "暂无执行方案"),
        OBJECTIVES.get(plan.get("objective"), "未记录"),
    )
    change("方案总运费（元）", old.get("total", "暂无执行方案"), plan["total"])
    if old.get("billableDays") or plan.get("billableDays"):
        change(
            "车天合计",
            sum(old.get("billableDays", {}).values()),
            sum(plan.get("billableDays", {}).values()),
        )
    # Plans may predate newly created orders. Derive the unallocated set
    # from actual assignments instead of reusing an old plan's snapshot.
    pending = [
        oid
        for oid, order in orders.items()
        if not order.get("cancel")
        and (not previous[oid] or any(p.get("waiting") for p in previous[oid]))
    ]
    if pending or plan["unassigned"]:
        change("尚未安排", pending, plan["unassigned"])
    # A shared tariff can also change the cost of a non-selected consignment.
    for oid in dict.fromkeys([*plan["changed"], *scope]):
        if len(scope) > 10 and oid not in plan["changed"]:
            continue
        a, b = previous[oid], current[oid]
        change(oid + " 线路", _route(a), _route(b))
        prior_times, next_times = _times(a), _times(b)
        if prior_times != next_times:
            change(oid + " 计划发到", prior_times or "未安排", next_times or "未安排")
        if old.get("costs", {}).get(oid) != plan["costs"].get(oid):
            change(
                oid + " 运费（元）",
                old.get("costs", {}).get(oid, "未安排"),
                plan["costs"].get(oid, "未安排"),
            )
    detail("变动订单", plan["changed"])
    for key in ("via", "avoid", "maxAdditional"):
        if key in payload:
            detail(labels[key], payload[key])


def phase(order):
    return "已取消" if order.get("cancel") else PHASES.get(order.get("phase"), "未记录")


def replaced_proposal(old, new, change):
    """Show exactly what would be overwritten, even on the first dispatch."""
    previous, current = parts_by(old), parts_by(new)
    change(
        "待审优化目标",
        OBJECTIVES.get(old.get("objective"), "未记录"),
        OBJECTIVES.get(new.get("objective"), "未记录"),
    )
    change("待审总运费（元）", old["total"], new["total"])
    old_scope, new_scope = old.get("orderIds", []), new.get("orderIds", [])
    if old_scope != new_scope:
        change("待审选中订单", old_scope, new_scope)
    for oid in dict.fromkeys([*old_scope, *new_scope, *previous, *current]):
        a, b = previous[oid], current[oid]
        if a == b and oid not in old_scope and oid not in new_scope:
            continue
        change(oid + " 待审线路", _route(a), _route(b))
        prior_times, next_times = _times(a), _times(b)
        if prior_times != next_times:
            change(oid + " 待审发到", prior_times or "未安排", next_times or "未安排")


def _order_impact(order, event):
    if not order:
        return "尚未创建"
    fields = [phase(order)]
    if event["type"] == "demand":
        fields.extend([order["b"], f"{order['q']} 箱", f"交期 D+{order['t']}"])
    if order.get("readyAt") is not None:
        fields.append("可发 " + _moment(order["readyAt"]))
    if order.get("eta") is not None and not order.get("cancel"):
        fields.append("预计 " + _moment(order["eta"]))
    fields.extend(order.get("issues", []))
    if order.get("affected"):
        fields.append(f"{len(order['affected'])} 项风险")
    return " · ".join(fields)


def _service_impact(r, event):
    if not r:
        return "班次不存在"
    kind = event["kind"]
    if kind in ("舱位缩减", "抢舱", "冷库容量不足"):
        if r.get("availableKg") is not None and r.get("availableM3") is not None:
            return f"{r['availableKg']:g} kg / {r['availableM3']:g} m³"
        return f"{r['q']} 箱"
    if kind == "涨价" or event["type"] == "market":
        return f"{r['p']} 元"
    if kind in ("制冷故障", "温度超标"):
        return "支持冷藏" if r["cold"] else "无冷藏保障"
    if r.get("closed"):
        return "暂停发运"
    available = "待确认" if r.get("pending") else "已确认"
    return f"{available} · {hours(r['t'])} 小时"


def risk_rows(s, after, event, change, detail, labels):
    target = event["target"]
    scope = TYPES[event["type"]]["scope"]

    def existing(state):
        return [
            x["kind"] + ("（待生效）" if x["status"] == "scheduled" else "")
            for x in state["events"]
            if x["status"] in ("active", "scheduled")
            and (
                x["target"] == target
                and TYPES[x["type"]]["scope"] == scope
                or scope == "resource"
                and target in x["resources"]
                or scope == "order"
                and target in x["affected"]
            )
        ]

    change(
        "影响对象",
        target + " · " + ("、".join(existing(s)) or "无登记风险"),
        target + " · " + ("、".join(existing(after)) or "无登记风险"),
    )
    for label, key, table, describe in (
        ("影响订单", "affected", "orders", _order_impact),
        ("影响班次", "resources", "resources", _service_impact),
    ):
        ids = event[key]
        if not ids:
            if key == "affected":
                change(
                    label,
                    "没有关联的执行订单",
                    "预计无受影响订单" if event["status"] == "scheduled" else "无受影响订单",
                )
            else:
                change(label, "没有关联班次", "无受影响班次")
            continue
        before_rows, after_rows = by_id(s[table]), by_id(after[table])
        previous = [k + " · " + describe(before_rows.get(k), event) for k in ids]
        current = [k + " · " + describe(after_rows.get(k), event) for k in ids]
        if event["status"] == "scheduled":
            current = [k + " · 预计生效时受影响" for k in ids]
        change(label, "\n".join(previous), "\n".join(current))
    detail("风险类型", event["name"] + " · " + event["kind"])
    effect = event_effect(event)
    if effect != event["kind"]:
        detail("影响程度", effect)
    if event["status"] != "resolved":
        detail("生效时间", _moment(event["at"]))
        detail("持续时间", f"{event['duration']} 小时" if event["duration"] else "手动解除")
    for key in ("kgPerBox", "m3PerBox", "note"):
        if event.get(key):
            detail(labels[key], event[key])


def quote_rows(s, quote, change, labels):
    last = next((q for q in s["quotes"] if q["order"] == quote["order"]), None)

    def fields(q):
        legs = [
            f"第 {leg['batch']} 批 · {leg['id']}" if leg.get("batch") else leg["id"]
            for leg in q["legs"]
        ]
        return dict(q, legs=" → ".join(legs))

    before, after = fields(last) if last else {}, fields(quote)
    for key in ("legs", "planId", "price", "fee", "margin", "total"):
        if key not in before and key not in after:
            continue
        label = {"price": "运输成本（元）", "total": "客户报价（元）"}.get(key) or labels[key]
        change(label, before.get(key, "未指定" if last else "暂无报价"), after.get(key, "未指定"))
