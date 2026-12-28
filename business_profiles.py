"""Master-data preferences and bounded planning context for one workspace.

Manual overrides live on the client/carrier row or in workspace metadata. An
order is its own source of truth. Rebuild observations so edits, cancellation
and reassignment cannot duplicate a vote or undo an operator's overrides.
"""

from collections import Counter, defaultdict

GOALS = {"cost": "费用优先", "fast": "时效优先", "stable": "减少改线"}
MODES = ("公路", "铁路", "航空", "海运")
FOCUS = {
    "price": "费用明细",
    "time": "到货与节点",
    "risk": "预警与预案",
    "booking": "订舱与运力确认",
}
FLEX = {
    "fixed": "严守原交期",
    "ask": "调整交期需协商",
    "flexible": "交期有弹性，仍需确认",
}
PARTNER = {"preferred": "优先合作", "normal": "常规合作", "cautious": "谨慎合作"}
TITLES = {"client": "客户", "carrier": "承运商", "company": "本公司"}
ROUTING = dict(priority=GOALS, mode=MODES, flexibility=FLEX, communication=FOCUS)
OPTIONS = dict(
    client=ROUTING,
    company=ROUTING,
    carrier=dict(communication=FOCUS, cooperation=PARTNER),
)

INTAKE = (
    "新建或修改订单时，仅在客户明确表达本单偏好时记录 preference，费用优先 cost、"
    "时效优先 fast、减少改线 stable。不得把时限、历史画像或操作人员本次重排目标当作客户表态。"
)
GUIDANCE = """
customerProfile.preferences 包含 orderPriority 本单明确偏好、client 客户画像和 company 本公司画像。priority 中 cost 费用优先、fast 时效优先、stable 减少改线。manual 列出人工维护的字段，其余来自业务统计，仅供参考。mode 是倾向方式。flexibility 中 fixed 须严守原交期、ask 调整须协商、flexible 有弹性仍须确认。communication 是沟通重点，price 费用明细、time 物流节点和时效、risk 预警预案、booking 订舱及运力确认。
先遵守操作人员明确指定的目标和全部履约约束。建议替代路线时优先考虑本单客户表态，再结合客户画像与本公司当前需求。公司 open 为未完成订单数，dueSoon 含已到期及未来一天内到期的未完成订单，atRisk 为风险订单。解释公司当下侧重如何影响取舍，有分歧要说明可沟通的条件。画像不代表授权，不得跳过重排目标追问、代替确认或调整交期。严守交期时不要建议放宽交期。
routes 中 keepsPath 表示是否沿用原路线，matches 列出符合的倾向（本组中单票费用最低、最早到达、沿用路线、含偏好运输方式），仅限已核算的候选。carriers 按批次 batch 和段次 leg 给出涉及的承运商画像。cooperation 中 preferred 优先合作、normal 常规合作、cautious 谨慎合作。结合各段沟通重点给调度员一项具体的承运商核实建议。不可把合作倾向当作运力承诺、准时率或安全保证。对客沟通禁止透露公司策略、其他订单、承运商内部评估、成本及画像。
"""


def validate(kind, raw):
    if not isinstance(kind, str) or kind not in OPTIONS or not isinstance(raw, dict):
        raise ValueError("请核对画像类型和内容")
    allowed = OPTIONS[kind]
    if raw.keys() - allowed.keys() - {"note"}:
        raise ValueError("画像包含不支持的字段")
    out = {}
    for key, value in raw.items():
        if not isinstance(value, str):
            raise ValueError("画像选项须为文本")
        value = value.strip()
        if not value:
            continue
        if key == "note":
            if len(value) > 240 or not value.replace("\n", "").isprintable():
                raise ValueError("画像备注限 240 个可显示字符")
        elif value not in allowed[key]:
            raise ValueError("请核对画像选项")
        out[key] = value
    return out


def save(s, p):
    kind, key = p.get("kind"), p.get("id")
    manual = validate(kind, p.get("manual"))
    if kind == "company":
        if key:
            raise ValueError("本公司画像不接受其他档案编号")
        row, field = s, "companyManual"
    else:
        row = next((x for x in s[kind + "s"] if x["id"] == key), None)
        if not row:
            raise ValueError("档案不存在，请先建档或刷新后再试")
        field = "profileManual"
    if manual:
        row[field] = manual
    else:
        row.pop(field, None)
    return (
        ("更新" if manual else "恢复自动")
        + TITLES[kind]
        + "画像"
        + (f" · {key}" if key else "")
    )


def _profile(manual, auto, facts, count, **metrics):
    return dict(
        manual=manual,
        auto=auto,
        effective={**auto, **manual},
        facts=facts,
        count=count,
        **metrics,
    )


def _demand(orders, manual, now, *, company=False):
    n = len(orders)
    auto, facts = {}, []
    active = [o for o in orders if o.get("phase") != "delivered"]
    soon = sum(o["t"] * 24 <= now + 24 for o in active)
    risk = sum(
        bool(o.get("risk") or o.get("affected") or o.get("issues")) for o in active
    )
    special = sum(bool(o.get("cold") or o.get("conditions")) for o in orders)
    votes = Counter(o["preference"] for o in orders if o.get("preference") in GOALS)
    if company:
        facts.append(
            f"当前 {n} 单未完成，其中 {soon} 单已到期或将在一天内到期，{risk} 单有风险。"
        )
    elif n:
        facts.append(
            f"共 {n} 笔有效订单，{special} 笔有冷藏或特殊发运要求，{sum(bool(o.get('merge')) for o in orders)} 笔允许合单。"
        )
        top = Counter(o.get("goods") for o in orders if o.get("goods")).most_common(2)
        if top:
            facts.append(
                "委托货品包括"
                + "、".join(f"{name[:32]}（{count} 单）" for name, count in top)
                + "。"
            )
        tags = Counter(
            t
            for o in orders
            for t in set(o.get("conditions") or ())
            | ({"冷藏"} if o.get("cold") else set())
        )
        if tags:
            facts.append(
                "发运要求包括"
                + "、".join(
                    f"{name}（{count} 单）"
                    for name, count in sorted(
                        tags.items(), key=lambda x: (-x[1], x[0])
                    )[:4]
                )
                + "。"
            )
    else:
        facts.append("尚无有效订单，可根据客户沟通结果维护偏好。")
    if votes:
        facts.append(
            "订单明确的客户偏好中，"
            + "、".join(f"{GOALS[k]} {v} 单" for k, v in votes.most_common())
            + "。"
        )
        goal, count = votes.most_common(1)[0]
        if count * 2 > sum(votes.values()):
            auto["priority"] = goal
        else:
            facts.append("没有一项偏好超过已明确订单的半数，未归纳统一目标。")
    if company and soon and not auto.get("priority"):
        auto["priority"] = "fast"
        facts.append("有未完成订单临近交期或已到期，建议优先核对时效。")
    if risk or special:
        auto["communication"] = "risk"
    elif soon or auto.get("priority") == "fast":
        auto["communication"] = "time"
    elif auto.get("priority") == "cost":
        auto["communication"] = "price"
    if n and not votes and not company:
        facts.append("订单未明确费用、时效或改线偏好。")
    return _profile(
        manual,
        auto,
        facts,
        n,
        open=len(active),
        dueSoon=soon,
        atRisk=risk,
        special=special,
        stated=sum(votes.values()),
    )


def _carrier(row, services):
    n = len(services)
    pending = sum(bool(r.get("pending")) for r in services)
    risk = sum(bool(r.get("affected") or r.get("closed")) for r in services)
    modes = Counter(r["mode"] for r in services)
    facts = [f"已登记 {n} 个班次，{pending} 个待确认，{risk} 个受异常影响或已停用。"]
    if modes:
        facts.append(
            "运输方式包括"
            + "、".join(f"{k}（{v} 班）" for k, v in modes.most_common())
            + "。"
        )
    auto = {}
    if n:
        auto["communication"] = "risk" if risk else "booking" if pending else "time"
        if row.get("cold") or row.get("capabilities"):
            caps = (["冷藏"] if row.get("cold") else []) + list(
                row.get("capabilities") or []
            )
            facts.append(
                "档案登记的承运能力包括"
                + "、".join(caps[:5])
                + "，具体以所选班次为准。"
            )
    return _profile(
        row.get("profileManual", {}), auto, facts, n, pending=pending, disrupted=risk
    )


def project(s):
    orders = [o for o in s["orders"] if not o.get("cancel")]
    grouped = defaultdict(list)
    for o in orders:
        grouped[o["name"]].append(o)
    by_name = {c["name"]: c["id"] for c in s.get("carriers", ())}
    services = defaultdict(list)
    for row in s.get("resources", ()):
        services[row.get("carrierId") or by_name.get(row["name"])].append(row)
    now = s.get("hour", 0)
    return dict(
        client={
            c["id"]: _demand(grouped[c["name"]], c.get("profileManual", {}), now)
            for c in s.get("clients", ())
        },
        company=_demand(
            [o for o in orders if o.get("phase") != "delivered"],
            s.get("companyManual", {}),
            now,
            company=True,
        ),
        carrier={
            c["id"]: _carrier(c, services[c["id"]]) for c in s.get("carriers", ())
        },
    )


def reference(profile, kind):
    """Free-form notes and names never enter recommendation inputs."""
    result = {
        k: v
        for k, v in profile.get("effective", {}).items()
        if k in OPTIONS[kind] and v in OPTIONS[kind][k]
    }
    manual = sorted(profile.get("manual", {}).keys() & result.keys())
    if manual:
        result["manual"] = manual
    if kind == "company":
        result.update({k: profile[k] for k in ("open", "dueSoon", "atRisk")})
    if kind == "client":
        result.update(
            orders=profile.get("count", 0),
            stated=profile.get("stated", 0),
            special=profile.get("special", 0),
        )
    return result


def attach(s, order, client, options, resources, profile):
    profiles = s.get("profiles") or project(s)
    customer = profiles["client"].get(client.get("id"), {})
    company = profiles["company"]
    preferences = dict(
        client=reference(customer, "client"),
        company=reference(company, "company"),
    )
    if order.get("preference") in GOALS:
        preferences["orderPriority"] = order["preference"]
    profile["preferences"] = preferences
    goals = {
        preferences.get("orderPriority"),
        preferences["client"].get("priority"),
        preferences["company"].get("priority"),
    }
    modes = {preferences["client"].get("mode"), preferences["company"].get("mode")} - {
        None
    }
    best = {
        key: min(o[key] for o in options)
        for key in ("cost", "arrival")
        if len(options) > 1 and all(o.get(key) is not None for o in options)
    }
    by_name = {c["name"]: c["id"] for c in s.get("carriers", ())}
    prior = sorted(
        (p.get("q"), p["legs"])
        for p in (s.get("plan") or {}).get("parts", ())
        if p["order"] == order["id"]
    )
    for option, route in zip(options, profile["routes"], strict=True):
        parts = option.get("parts") or [option]
        if prior and all(p.get("q") for p in parts):
            route["keepsPath"] = prior == sorted((p["q"], p["legs"]) for p in parts)
        matches = []
        if "cost" in goals and "cost" in best and option["cost"] == best["cost"]:
            matches.append("候选中本单费用最低")
        if (
            "fast" in goals
            and "arrival" in best
            and option["arrival"] == best["arrival"]
        ):
            matches.append("候选中最早到达")
        if "stable" in goals and route.get("keepsPath"):
            matches.append("沿用原路线")
        used = {
            resources.get(rid, {}).get("mode")
            for part in parts
            for rid in part.get("legs", ())
        }
        matches.extend("含" + mode + "区段" for mode in sorted(modes & used))
        if matches:
            route["matches"] = matches
        items, seen = [], set()
        for i, part in enumerate(parts, 1):
            for j, rid in enumerate(part.get("legs", ()), 1):
                r = resources.get(rid, {})
                key = r.get("carrierId") or by_name.get(r.get("name"))
                carrier = profiles["carrier"].get(key)
                if not carrier or key in seen:
                    continue
                seen.add(key)
                item = reference(carrier, "carrier")
                if item:
                    items.append(dict(batch=i, leg=j, **item))
        if items:
            route["carriers"] = sorted(items, key=lambda x: not x.get("manual"))[:8]


def reasons(profile, ordinal=None):
    p = profile.get("preferences")
    if not p:
        return []
    lines = []
    if p.get("orderPriority"):
        lines.append("本单客户明确要求" + GOALS[p["orderPriority"]] + "。")
    for key, label in (("client", "客户"), ("company", "本公司")):
        data = p[key]
        goals = []
        for field, labels in (
            ("priority", GOALS),
            ("mode", {}),
            ("flexibility", FLEX),
            ("communication", FOCUS),
        ):
            if field in data:
                value = data[field]
                text = labels.get(value, value)
                if field == "communication":
                    text = "沟通侧重" + text
                if field == "mode":
                    text = "偏好" + text
                goals.append(
                    text
                    + ("（人工）" if field in data.get("manual", ()) else "（自动）")
                )
        if goals:
            lines.append(label + "画像 · " + "，".join(goals) + "。")
    c = p["company"]
    if c["open"]:
        lines.append(
            f"本公司待履约 {c['open']} 单，其中 {c['dueSoon']} 单已到期或将在一天内到期，{c['atRisk']} 单有风险。"
        )
    for r in profile["routes"]:
        if ordinal is not None and r["ordinal"] != ordinal:
            continue
        label = "本路线" if ordinal else f"方案 {r['ordinal']}"
        if r.get("matches"):
            lines.append(f"偏好匹配 · {label}，" + "、".join(r["matches"]) + "。")
        facts = []
        for item in r.get("carriers", ()):
            if not item.get("manual") and item.get("communication") == "time":
                continue
            detail = []
            if item.get("cooperation"):
                detail.append(PARTNER[item["cooperation"]])
            if item.get("communication"):
                detail.append("沟通重点为" + FOCUS[item["communication"]])
            batch = f"第{item['batch']}批" if item["batch"] > 1 else ""
            facts.append(f"{batch}第{item['leg']}段" + "、".join(detail))
        if facts:
            lines.append("承运商 · " + label + "，" + "，".join(facts) + "。")
    return lines
