"""Read-only route comparisons for the agent, using the route editor's exact planner."""

import re

import core
import business_profiles
import decision_profile
import route_planning
import route_tradeoffs
from ai_tools import event_effect, pick
from scheduling import hours, parts_by
from route_risk import completed_services, evidence_for

GUIDANCE = (
    business_profiles.INTAKE
    + decision_profile.GUIDANCE
    + """
推荐路线须先结合 customerProfile 和本单实际要求，指出最能解释建议的一条履约记录或统计，按方案序号说明这条经验怎样影响取舍。无合适历史时直接说明本次主要按运力、约束和交期判断。不要根据客户等级猜测其预算。若用户明确指定优化目标，应保留该目标并单独给出有依据的备选建议。
界面会单独展示对比表和决策依据。回复先说建议，再用两三句话说明本单最关键的取舍，最后给一句可与客户沟通的话。不要重复整张表，不要输出表格、标题、英文字段名或工具名称。
核算结果中的 tradeoffs 已按运费、到达时间和在途异常筛选。比较方案或生成重排草案时主动给出业务研判。用原 ordinal 方案编号和 baseOrdinal 基准，量化本单多花多少元能提前多少小时，或晚多久可节省多少元，并说清交期余量及未解除的风险。指出最值得与客户沟通的选择，给一句可直接询问客户的话，询问加急预算或收货时间弹性。成本差不是对客报价，不得直接承诺加价或折扣。若选择不划算请直说，无合适备选不可编造。joint 为多单联合重排，单票费用是分摊，须核对整批总运费与其他订单时效，不得混搭不同整批方案。historyCount 为对应区段历史样本，delayedCount 为其中延误数，不等同预测概率。
"""
)


def focus_order(previous, selected):
    """Use only verified tool results from the last exchange, never answer text."""
    if selected or not previous:
        return selected or ""
    last = previous[-1]
    ids = {item["order"] for item in last.get("comparisons", [])}
    for item in last.get("lookups", []):
        if item.get("entity") == "订单":
            if item["count"] != 1:
                return ""
            ids.update(item.get("ids", []))
        elif item.get("order"):
            ids.add(item["order"])
    return next(iter(ids)) if len(ids) == 1 else ""


def followup_order(s, body, previous):
    """A live single-order reference for a new request, never prior action authority."""
    if body.order:
        return _same_subject(s, body.text, body.order)
    if not previous or body.reference:
        return ""
    last = previous[-1]
    if (
        last.get("inherited")
        or last.get("kind") != "agent"
        or last.get("thread") != body.thread
        or last.get("scenario") != s["scenario"]
        or bool(last.get("lab")) != body.lab
        or last.get("rev") != s["rev"]
        or last.get("hour") != s["hour"]
        or last.get("selectedOrder")
        or last.get("riskImpact")
    ):
        return ""
    oid = focus_order(previous, "")
    if not oid or not any(o["id"] == oid and not o.get("cancel") for o in s["orders"]):
        return ""
    return _same_subject(s, body.text, oid)


def _same_subject(s, text, oid):
    # A different or mistyped identifier must never silently target the old order.
    tokens = set(re.findall(r"[\w.:-]+", text.casefold(), re.ASCII))
    tokens.discard(oid.casefold())
    if any(o["id"].casefold() in tokens for o in s["orders"]):
        return ""
    tokens.difference_update(r["id"].casefold() for r in s["resources"])
    if any(re.search(r"[a-z][\w.-]*\d", t) and not t.endswith("m3") for t in tokens):
        return ""
    return oid


def _signature(parts):
    return sorted((p["q"], tuple(p["legs"])) for p in parts)


def _parts(parts):
    result = dict(parts=[pick(p, "q legs") for p in parts])
    if len(parts) == 1:
        result["legs"] = parts[0]["legs"]
    return result


def compare(s, oid):
    if not oid:
        raise ValueError("要查看哪笔订单的备选路线？请指定订单编号。")
    order = core.lookup(s, "orders", oid)
    request = route_planning.RouteRequest(
        order=oid, scenario=s["scenario"], rev=s["rev"], hour=s["hour"]
    )
    result = route_planning.options_for(s, request)
    return _format(s, order, result)


def _format(s, order, result, *, joint=False, draft=False):
    oid = order["id"]
    plan = s.get("plan") or {}
    prior = parts_by(plan)[oid]
    completed = completed_services(s, oid)
    current = None
    if prior:
        current = dict(
            **_parts(prior),
            completedLegs=sorted(completed),
            phase=order["phase"],
            location=order.get("location"),
            cost=plan.get("costs", {}).get(oid),
            arrival=None if order.get("missedConnection") else order.get("eta"),
        )
    services = core.by_id(s["resources"])
    active = {e["id"]: e for e in s["events"] if e["status"] == "active"}
    rows = []
    for ordinal, (option, evidence) in enumerate(
        zip(result["options"], result["evidence"], strict=True), 1
    ):
        parts = option["parts"]
        legs = list(dict.fromkeys(r for p in parts for r in p["legs"]))
        exposure = []
        for hit in evidence["events"]:
            event = active.get(hit["id"])
            if event:
                exposure.append(
                    dict(
                        **pick(event, "id kind target"),
                        effect=event_effect(event),
                        legs=[
                            rid
                            for rid in legs
                            if rid not in completed
                            and rid in event.get("resources", ())
                        ],
                    )
                )
        cost, arrival = option["cost"], option["arrival"]
        rows.append(
            dict(
                **_parts(parts),
                ordinal=ordinal,
                label=option["label"],
                samePath=_signature(parts) == _signature(prior),
                p=cost,
                **(dict(fleetCost=option["total"]) if joint else {}),
                arrival=arrival,
                costDelta=round(cost - current["cost"], 2)
                if current and current["cost"] is not None
                else None,
                arrivalDelta=arrival - current["arrival"]
                if current and current["arrival"] is not None
                else None,
                exposure=exposure,
                activeCount=evidence["activeCount"],
                historyCount=evidence["historyCount"],
                delayedCount=evidence["delayedCount"],
            )
        )
    base = (
        0
        if draft
        else next(
            (
                i
                for i, row in enumerate(rows)
                if row["samePath"] and row["costDelta"] == row["arrivalDelta"] == 0
            ),
            0,
        )
    )
    info = dict(
        order=oid,
        current=current,
        deadline=hours(order["t"]),
        rows=rows,
        issues=result["issues"],
        tradeoffs=route_tradeoffs.compare(rows, hours(order["t"]), base),
        joint=joint,
    )
    # Keep the model's data bounded even for large, split consignments. The UI
    # retains all parts, while the tool response shows complete cost and ETA.
    compact = []
    for row in rows:
        compact.append(dict(row, parts=row["parts"][:6], batchCount=len(row["parts"])))
    data = dict(
        **{k: v for k, v in info.items() if k not in ("rows", "current")},
        customerProfile=decision_profile.build(s, oid, result["options"]),
        requirements=pick(order, "goods q cold conditions kgPerBox m3PerBox a b"),
        current=dict(current, parts=current["parts"][:6]) if current else None,
        entity="candidate",
        count=len(rows),
        rows=compact,
        services={
            rid: pick(services[rid], "a b mode name")
            for rid in dict.fromkeys(
                r for row in compact for part in row["parts"] for r in part["legs"]
            )
        },
    )
    if core.NO_CAPACITY in info["issues"]:
        data["warning"] = core.NO_CAPACITY
    return info, data


def for_draft(s, draft, params):
    """Compare the actual confirmation ticket with other complete, budgeted schedules."""
    ids = draft["orderIds"]
    if not ids:
        return {}
    joint = len(ids) > 1
    cap = params.get("maxAdditional")

    def within(total):
        return cap is None or total - s["plan"]["total"] <= cap

    choices = {}
    representative = {}
    if not joint:
        oid = ids[0]
        req = route_planning.RouteRequest(
            order=oid,
            scenario=s["scenario"],
            rev=s["rev"],
            hour=s["hour"],
            objective=params["objective"],
            via=params.get("via", []),
            avoid=params.get("avoid", []),
        )
        result = route_planning.options_for(s, req)
        first = route_planning._option(draft, oid, [], "本次草案")
        if not first or not result["options"]:
            return {}
        options = [first]
        for row in result["options"]:
            if within(row["total"]) and _signature(row["parts"]) != _signature(
                first["parts"]
            ):
                options.append(row)
        choices[oid] = options[:3]
    else:
        # Re-optimise the whole selected set together. Independent single-order
        # trials might claim the same spare truck several times.
        plans = [(draft, "本次草案")]
        for goal in ("cost", "fast"):
            if goal == params["objective"]:
                continue
            alternative = core.preview(s, dict(params, objective=goal), seconds=4)
            if set(alternative["unassigned"]) == set(draft["unassigned"]) and within(
                alternative["total"]
            ):
                plans.append((alternative, route_planning.LABELS[goal]))
        for oid in ids:
            try:
                route_planning._context(s, oid)
            except ValueError:
                continue
            options = [
                route_planning._option(plan, oid, [], label) for plan, label in plans
            ]
            if options[0] and len(representative) < 3:
                representative[oid] = [options[0]]
            if all(options) and any(
                row["arrival"] != options[0]["arrival"]
                or row["cost"] != options[0]["cost"]
                for row in options[1:]
            ):
                choices[oid] = options
    result = {}
    orders = core.by_id(s["orders"])
    for oid, options in (choices or representative).items():
        for i, row in enumerate(options, 1):
            row["id"] = f"r{i}"
        evidence = evidence_for(s, oid, options)
        info = _format(
            s,
            orders[oid],
            dict(options=options, evidence=evidence, issues=[]),
            joint=joint,
            draft=True,
        )
        if not joint or not choices or info[0]["tradeoffs"]:
            result[oid] = info
        if len(result) == 3:
            break
    return result
