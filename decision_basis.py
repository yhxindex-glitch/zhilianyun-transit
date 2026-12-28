"""Human-readable facts from the exact snapshots used for a recommendation."""

import re
import decision_profile
from scheduling import hours

GOALS = {"cost": "费用最低", "fast": "尽快送达", "stable": "减少改线"}

REFERENCE_GUIDANCE = """
客户历史数量由系统直接引用。需要引用时在建议后独立写【履约1】、【履约2】等标记，数字为对应的方案序号；系统将把它替换为该路线的真实历史数据。只有一个订单时才用。不得在正文中自行复述或计算历史样本数、延误数、比例。定性解释为什么该证据会改变建议。对客话术要单独起行，只询问收货时间或加急预算，严禁报出内部运费或直接承诺价格。
"""

# Numeric history claims come from the matched records, never from generated
# prose. This validation runs only after an actual planning tool result.
_REFERENCE = re.compile(r"【履约(\d{1,3})】")
_HISTORY = re.compile(
    r"延误|晚到|逾期|历史|准时|履约|同货品|同类|同条件|样本|运输记录|过往"
)
_COUNT = re.compile(
    r"(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万]+)\s*(?:次|段|笔|条|票|单(?:记录|曾|延误)|%|％)|(?:延误|逾期|准时)(?:数|次数)?[为共约：:\s]*\d+(?![\d.]*\s*(?:小时|天|分钟))"
)
_PRICE = re.compile(r"[￥¥]|\d[\d,.]*\s*元")
_CUSTOMER = re.compile(
    r"问客户|客户说|对客户|向客户|给客户|客户沟通|向您|请问|“|”|报价为"
)


def grounded(text, profiles):
    """Resolve route citations and keep raw operational costs out of customer scripts."""
    if not profiles:
        return text
    profile = profiles[0] if len(profiles) == 1 else None
    refs = {}
    if profile:
        for route in profile["routes"]:
            n = route["ordinal"]
            reasons = decision_profile.reasons(dict(profile, routes=[route]))
            refs[str(n)] = next((r for r in reasons if r.startswith(f"方案 {n}")), "")
    output = []
    suppressed = False
    quote = False
    for line in text.splitlines():
        if _PRICE.search(line) and _CUSTOMER.search(line):
            quote = True
            continue
        parts = []
        for sentence in re.split(r"(?<=[。！？])", line):
            if _HISTORY.search(sentence) and _COUNT.search(sentence):
                suppressed = True
                continue
            parts.append(_REFERENCE.sub(lambda m: refs.get(m[1], ""), sentence))
        if parts:
            output.append("".join(parts))
    if suppressed:
        if profile:
            output += ["", *decision_profile.reasons(profile)]
        else:
            output.append("各订单的历史记录按方案分别列在决策依据中。")
    if quote:
        output.extend(
            ["", "请先向客户确认收货时间和可接受的加急预算，客户报价需另行核算。"]
        )
    return re.sub(r"\n{3,}", "\n\n", "\n".join(output)).strip()


def section(title, *facts):
    return {"title": title, "facts": list(dict.fromkeys(f for f in facts if f))}


def clock(hour):
    day, minutes = divmod(round(hour * 60), 1440)
    return f"D+{day} {minutes // 60:02d}:{minutes % 60:02d}"


def money(n):
    return f"{n:,.2f}".rstrip("0").rstrip(".") + " 元"


def shipment(order, params=None):
    params = params or {}
    override = params.get("overrides", {}).get(order["id"], {})
    o = {**order, **override}
    cargo = [o["goods"], f"{o['q']} 箱"]
    for k, unit in (("kgPerBox", "kg"), ("m3PerBox", "m³")):
        if o.get(k) is not None:
            cargo.append(f"{round(o[k] * o['q'], 6):,g} {unit}")
    conditions = list(o.get("conditions", []))
    if o.get("cold"):
        conditions.append("全程冷藏")
    constraints = []
    if params.get("objective") in GOALS:
        constraints.append("优先目标为" + GOALS[params["objective"]])
    for k, label in (("via", "必经"), ("avoid", "避开")):
        if params.get(k):
            constraints.append(label + " " + "、".join(params[k]))
    if params.get("maxAdditional") is not None:
        constraints.append("整批追加预算上限 " + money(params["maxAdditional"]))
    return section(
        o["id"] + (" · 试算条件" if override else " · 订单要求"),
        f"{o['a']} → {o['b']}，须在 {clock(hours(o['t']))} 前送达。",
        " · ".join(cargo + list(dict.fromkeys(conditions))),
        "，".join(constraints),
    )


def _tradeoffs(rows):
    for item in rows:
        dc, dt = item["costDelta"], item["arrivalDelta"]
        cost = ("少花 " if dc < 0 else "多花 ") + money(abs(dc)) if dc else "运费相同"
        time = (
            ("晚到" if dt > 0 else "提前") + f" {abs(dt):g} 小时"
            if dt
            else "到达时间相同"
        )
        yield f"方案 {item['ordinal']} 比方案 {item['baseOrdinal']} {cost}，{time}，距交期还有 {item['slackHours']:g} 小时。"


def historical(profile):
    return section("业务画像与运输记录", *decision_profile.reasons(profile))


def routes(order, data, params=None):
    """Keep the route ordinals and the comparison baseline presented in the reply."""
    rows = data["rows"]
    if not rows and not data["issues"]:
        return []
    facts = []
    if rows:
        best = min(rows, key=lambda r: r["p"])
        first = min(rows, key=lambda r: r["arrival"])
        if len(rows) == 1:
            facts.append(
                f"本轮仅列出一个可行方案，运费 {money(best['p'])}，预计 {clock(first['arrival'])} 到达。"
            )
        else:
            facts.append(
                f"在列出的 {len(rows)} 个可行方案中，方案 {best['ordinal']} 成本最低（{money(best['p'])}），方案 {first['ordinal']} 最早到达（{clock(first['arrival'])}）。"
            )
        facts.extend(_tradeoffs(data["tradeoffs"]))
        if data["joint"]:
            facts.append(
                "多笔订单联合排车，单票成本按整批方案分摊，各方案的班次不能任意混用。"
            )
    exposure = {}
    for row in rows:
        for event in row["exposure"]:
            label = f"{event['target']} · {event['kind']}"
            if event["effect"] != event["kind"]:
                label += "，" + event["effect"]
            exposure.setdefault(label, []).append(str(row["ordinal"]))
    facts.extend(
        f"方案 {'、'.join(ids)} 仍受影响。{text}。"
        for text, ids in list(exposure.items())[:3]
    )
    facts.extend(data["issues"])
    return [
        shipment(order, params),
        historical(data["customerProfile"]),
        section("方案比较与限制", *facts),
    ]


def _trial(trace):
    item = trace["data"]
    if trace["name"] == "simulate":
        plan = item["result"]
        if plan["unassigned"] or not plan["parts"]:
            return item.get("warning") or "在本次试算条件下，尚未找到完整可执行的路线。"
        end = max(p["times"][-1][1] for p in plan["parts"])
        return f"按{GOALS[plan['objective']]}试算，本单运费 {money(plan['orderCost'])}，最后一批预计 {clock(end)} 到达。"
    count = f"涉及 {item['affected']} 单，调整 {item['changed']} 单，尚未安排 {item['unassigned']} 单。"
    if trace["name"] == "impact":
        p = item["params"]
        count = f"假设{p['target']}发生{p['kind']}。" + count
    if item["comparable"]:
        return (
            count
            + f"整批运费由 {money(item['original'])} 变为 {money(item['total'])}。"
        )
    return count + "两次安排的订单范围不可直接比较，不能据总额判断节省。"


def transport(order, traces, profile):
    """Do not turn status lookups, intake, recalls or draft wording into decisions."""
    valid = [t for t in traces if "error" not in t["data"]]
    trials = [t for t in valid if t["name"] in ("simulate", "impact", "fleet")]
    routes = next(
        (
            t["data"]
            for t in valid
            if t["name"] == "routes" and not t["data"]["originOnly"]
        ),
        None,
    )
    if not trials and not routes:
        return []
    facts = [_trial(t) for t in trials]
    if routes:
        options = routes["options"]
        count = sum(not (r["issues"] or r["pending"]) for r in options)
        facts.append(
            f"本轮列出 {len(options)} 个选项，其中 {count} 个通过运力和时限校验。"
        )
        facts.extend(_tradeoffs(routes.get("tradeoffs", [])))
    if len(trials) == 1 and trials[0]["name"] == "simulate":
        params = trials[0]["data"]["params"]
    else:
        params = {}
    return [shipment(order, params), historical(profile), section("方案核算", *facts)]
