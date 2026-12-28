"""Ground model-reported disruptions in the operational network and the confirmed revision."""

import core
import route_planning
from scheduling import hours
from agent_clarification import OPTIONS, missing
from agent_business import KEYS, prepare, referenced

KINDS = {
    kind: spec for spec in core.sim.CATALOG for kind in spec["fields"][0]["options"]
}
GUIDANCE = """
主动识别业务风险。根据整句话及上下文区分新发生的事实、询问、否定、引用、新闻举例、已解除或假设。用户只是陈述新出现的异常，即使没提出要求（如“苏州大暴雪了”“车队刚来电话说今晚的车取消了”），优先单独调用 risk_signal，系统会确认是否登记，信息不足也调用它，不能擅自登记。仅提到天气、假设、历史、已解除或查询时不要建议新建。明确让登记时使用 prepare(event)。明确上报一批货的在途状态仍用 tracking。禁止凭感觉估计延误、涨幅、持续时间等参数。
risk_signal 的 kind 按语义对应事件目录。target 按作用范围用业务节点原名、运输方式、订单号或班次号，不清楚就留空。用户只给出地点时不要编造班次。value 按业务单位，天气为每段延误小时，duration 为持续小时，明确手动解除才传 0。未说的字段省略。已有 pendingClarification.action=event 时，用户表示愿意登记或补充信息，调用 prepare(action="event") 传新增字段即可，保留原目标。用户拒绝登记或拒绝本轮重排，用 risk_signal(decline=true)。确认后若 pendingClarification.field=impact，用户要重排这批订单用 prepare(solve)，沿用给出的 orderIds，未指定目标则先问，不能擅自扩大范围。换话题立即停止原流程。
"""


def review(s, event):
    """Offer only orders whose unshipped portion can actually be replanned."""
    orders = core.by_id(s["orders"])
    rows, ids = [], []
    for oid in event["affected"]:
        o = orders.get(oid)
        if not o:
            continue
        blocked = ""
        try:
            route_planning._context(s, oid)
        except ValueError as exc:
            blocked = str(exc)
        if not blocked:
            ids.append(oid)
        rows.append(
            dict(
                id=oid,
                a=o["a"],
                b=o["b"],
                eta=None if o.get("missedConnection") else o.get("eta"),
                deadline=hours(o["t"]),
                missed=bool(o.get("missedConnection")),
                blocked=blocked,
                transit=o.get("phase") == "transit",
            )
        )
    rows.sort(
        key=lambda x: (
            not x["missed"],
            (x["deadline"] - x["eta"]) if x["eta"] is not None else 0,
        )
    )
    info = dict(
        event=event["id"],
        kind=event["kind"],
        target=event["target"],
        rows=rows,
        rev=s["rev"],
        services=len(event["resources"]),
    )
    out = dict(riskImpact=info)
    if ids:
        question = f"要重新规划其中可调整的 {len(ids)} 笔订单吗？请选择优先目标，或告诉我要调整哪些订单。"
        out["clarification"] = dict(
            action="solve",
            field="impact",
            question=question,
            event=event["id"],
            data=dict(orderIds=ids),
            options=[*OPTIONS, dict(value="skip", label="暂不重排")],
        )
    return out


def _targets(s, scope):
    if scope in ("order", "resource"):
        return [r["id"] for r in s[scope + "s"]]
    if scope == "mode":
        return sorted({r["mode"] for r in s["resources"]})
    return sorted({r[key] for r in s["resources"] for key in ("a", "b")})


def handle(s, incoming, user, body, known, check, pending, *, observe=False):
    """Never infer intent from keywords. Only a model tool call or a verified choice enters here."""
    prior = pending if pending and pending.get("action") == "event" else {}
    if not isinstance(incoming, dict) or incoming.keys() - KEYS["event"]:
        raise ValueError("请只提供异常事件字段。")
    fields = {k: v for k, v in incoming.items() if v is not None and v != ""}
    old = prior.get("data", {})
    if any(
        k in fields and k in old and fields[k] != old[k] for k in ("kind", "target")
    ):
        prior, old = {}, {}
    data = dict(old, **fields)
    given = (prior.get("given", "") + "\n" + body.text).strip()[-4800:]
    known.update(prior.get("refs", []))
    if body.choice.startswith("target-"):
        data["target"] = prior["targets"][int(body.choice[7:])]
        known.add(data["target"])
    kind = data.get("kind")
    spec = KINDS.get(kind)
    target = data.get("target", "")
    if not isinstance(target, str):
        raise ValueError("请提供异常涉及的地点或编号。")
    wants = (
        prior.get("wants", False)
        or (not observe and not body.choice)
        or body.choice == "register"
    )

    def question(text, options=(), **extra):
        q = dict(
            field="risk",
            action="event",
            question=text,
            options=list(options),
            target=data.get("target", ""),
            data=data,
            given=given,
            wants=wants,
            refs=[target] if target and target in known else [],
            **extra,
        )
        return text, dict(clarification=q)

    if not spec:
        data.pop("kind", None)
        return question("这次具体发生了什么情况，影响哪个地点、班次或订单？")
    data["type"] = spec["id"]
    scope = spec["scope"]
    targets = _targets(s, scope)
    key = dict(location="节点", order="订单", resource="班次", mode="运输方式")[scope]
    if target and scope in ("order", "resource"):
        try:
            referenced(target, given, body.order, known)
            known.add(target)
        except ValueError:
            target = ""
    if target not in targets or (
        scope == "location" and target not in given and target not in known
    ):
        data.pop("target", None)
        possible = [t for t in targets if target and (target in t or t in target)]
        if not possible and len(targets) <= 6:
            possible = targets
        opts = [dict(label=t, value=f"target-{i}") for i, t in enumerate(possible[:8])]
        return question(
            f"要核实{kind}影响的哪个{key}？请提供系统内的{key}名称或编号。",
            opts,
            targets=possible[:8],
        )

    existing = next(
        (
            e
            for e in s["events"]
            if e["status"] == "active"
            and (e["type"], e["target"], e["kind"]) == (spec["id"], target, kind)
        ),
        None,
    )
    if existing:
        return f"{target} 的{kind}已经登记，当前仍在生效。已核对最新影响范围。", review(
            s, existing
        )

    if not wants:
        return question(
            f"你提到{target}发生了{kind}。需要将它登记为风险，并检查哪些订单会受影响吗？",
            [
                dict(label="登记并检查影响", value="register"),
                dict(label="暂不登记", value="skip"),
            ],
        )
    args = dict(action="event", data=data)
    context = dict(
        action="event", target=target, given=prior.get("given", ""), refs=list(known)
    )
    need = missing(args, body, context, known)
    if need:
        return question(need["question"])
    try:
        operation = prepare(s, args, user, body, known, check)
    except ValueError as exc:
        return question(str(exc).rstrip("。") + "。请核对后补充。")
    return "请核对风险及预计影响范围。确认登记后会检查受影响订单和可调整的区段。", dict(
        operation=operation
    )
