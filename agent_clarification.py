"""Clarifications at the chat boundary, before any solver run or approval ticket."""

import re

from fastapi import HTTPException

import agent_business as business
import core


OPTIONS = [
    dict(value="cost", label="费用最低", description="在满足交期的方案中优先降低运费"),
    dict(value="fast", label="尽快送达", description="优先提前送达，运费可能增加"),
    dict(value="stable", label="减少改线", description="尽量沿用原有班次和线路"),
]
LABELS = {o["value"]: o["label"] for o in OPTIONS}

GUIDANCE = """
先分清用户在问情况、比较方案，还是明确要求改变业务。只问缺少且会改变结果的信息，已选订单、用户说清的条件不重复问。不能从历史偏好、系统默认、查询结果中替用户选择。一次只问当前最关键的一个问题，能给具体选项时列出选项和编号。
用户让你“重排一下”“重新规划”“重排序订单”“重新安排这批订单”是调度请求。明确要求按某列排序展示订单则只查询。调度缺范围时先问订单编号。选中了订单可用它，没选时不可随便选第一单或全部订单。明确要求所有订单才用 allOrders。
contextOrder 是本对话刚核实的唯一订单。用户紧接着说“重新规划一下”、询问其风险、改数量、更新运输进度等，未换对象时沿用该编号。重排时把编号放入 orderIds，只追问缺少的优化目标。用户明确换单、另有所指或存在多种解释时先查询新对象，仍有歧义则 clarify 并传 changeScope=true。禁止把历史指令、旧草案或助手推荐当作本次确认。
做调度时，费用最低 cost、尽快送达 fast、减少改线 stable 必须由用户决定。只说最优、按常规、费用和时间都要但没有主次、只给预算/交期/避开班次，都没有指定目标。此时用 clarify，field 填 objective，data 传已确定的 orderIds 或 allOrders 和限制条件，不传猜测的目标。缺订单用 field=scope，也保留给定目标。目标清楚时直接 prepare solve。basis 填用户表达优先级的原话。不要用 transport 代替调度追问。
pendingClarification 仅属于最近一轮未解决的追问。用户补充条件时结合它与上一轮原话继续原请求，保留已明确的订单、金额上限和班次限制。用户换话题、取消或仅询问含义就停止原操作，禁止自动提交。对缺项调用 clarify，不能只返回一句没有工具调用的提问。
报价草案需明确采用哪条路线或已批方案、是否加收服务费或加价，金额不明要问。回款问客户和金额，改单问改哪个字段及新值，单证问名称和新状态。运力价格要问计费单位，提前预订天数和指定发车日须区分。异常区分对象、事件类型、影响幅度和持续时间，不要套用默认数值。取消、删除、解锁、审批等有多个候选时先列出具体对象让用户选。没有明确解除时间且用户说手动解除时传 duration=0。不要为只读查询、分析或非必填备注强行追问。
"""


def resume(body, previous, hour):
    """Only the last, local, unchanged turn may be answered as a choice."""
    last = previous[-1] if previous else {}
    pending = last.get("clarification")
    if (
        not pending
        or last.get("inherited")
        or last.get("kind") != "agent"
        or last.get("thread") != body.thread
        or last.get("riskImpact", {}).get("rev", last.get("rev")) != body.rev
        or last.get("hour") != hour
        or last.get("scenario") != body.scenario
        or bool(last.get("lab")) != body.lab
        or (last.get("selectedOrder") or "") != (body.order or "")
    ):
        pending = None
    if body.replyTo is not None and (not pending or body.replyTo != last["messageId"]):
        raise HTTPException(409, "这条追问已失效，请查看当前对话的最新消息。")
    if body.choice and (
        body.replyTo is None
        or pending.get("field") not in ("objective", "tracking", "risk", "impact")
        or not any(
            o["value"] == body.choice and o["label"] == body.text
            for o in pending["options"]
        )
    ):
        raise HTTPException(409, "选项与当前追问不符，请重新选择。")
    return pending


def ask(field, question, **context):
    options = OPTIONS if field == "objective" else []
    return dict(field=field, question=question, options=options, **context)


def scope_name(data):
    if data.get("allOrders"):
        return "全部订单"
    ids = data["orderIds"]
    return "、".join(ids[:3]) + (f" 等 {len(ids)} 笔订单" if len(ids) > 3 else "")


def selection(body, pending):
    data = dict(pending["data"], objective=body.choice)
    answer = f"已按「{LABELS[body.choice]}」为 {scope_name(data)} 生成重排草案。请核对变化后确认。"
    return dict(action="solve", data=data, explanation=answer)


# Validate a proposed tool argument against the user's words. These checks never
# route messages, create a task or choose a fallback objective.
_GOALS = {
    "cost": r"最(?:低(?:的)?(?:费用|运费|成本|价格|价钱)|便宜|省钱|省运费|划算)|(?:费用|成本|运费|价格|花费|低价|省钱)(?:最[低少小]|优先|为[主先]|第一|越低越好)|省(?:点|些)?钱|便宜(?:些|点|的)|(?:降低|压低|节省|省|省点|少花)(?:费用|成本|运费)|低成本|低运费|cost",
    "fast": r"最快|尽快|最早(?:到|送|抵)|加快|越快越好|越早越好|(?:赶快|早点|早些|快点|早一点|快一点|早日|提前)(?:到|送|抵)|(?:时效|时间|速度|快)(?:最短|优先|为[主先]|第一)|最短(?:的)?(?:时间|用时)|用时最短|快些|快一点|快点|fast",
    "stable": r"减少改线|少(?:改|变动|调整|换)|稳定(?:优先|为[主先]|第一)|尽量不(?:改|变|换|调)|(?:沿用|保留|保持|维持)(?:原|现)|改动最少|stable",
}
_ALL = re.compile(
    r"(?:所有|全[部量]|全体)(?:的)?(?:订单|单子|运单|重排|调度|安排|重新|规划)|(?:订单|单子|运单)(?:全[部量]|都)|全单重排"
)


def _explicit(goal, text, basis, answering):
    if not isinstance(goal, str) or goal not in LABELS:
        return False
    words = re.sub(r"\s+", "", text.lower())
    if (
        answering
        and re.sub(r"^(?:我)?(?:就)?(?:选择|选|要|用|按)?", "", words.strip("，。！"))
        in {
            "cost": ("费用", "运费", "成本", "价格", "便宜", "第一个", "1"),
            "fast": ("速度", "时效", "时间", "快", "第二个", "2"),
            "stable": ("稳定", "原路线", "少变动", "第三个", "3"),
        }[goal]
    ):
        return True
    if re.search(
        "没想好|不确定|还没决定|怎么选|先比较|只比较|先对比|暂不|别重排|先不排", words
    ):
        return False
    matches = set()
    mentioned = False
    for key, pattern in _GOALS.items():
        for m in re.finditer(pattern, words):
            mentioned = True
            if not re.search(
                r"(?:不|别|不要|不用|并非|不是|无需|不必|排除|不想)(?:以|要|优先|按|按照|选|选择|考虑|考虑按|只考虑|只按|用)?$",
                words[: m.start()],
            ):
                matches.add(key)
    if mentioned:
        return matches == {goal}
    # Less common wording requires a literal, meaningful quote from this turn.
    if not isinstance(basis, str) or not basis or basis not in text or len(basis) > 48:
        return False
    anchor = {
        "cost": "省|便宜|降本|经济|划算",
        "fast": "快|提速|早到|赶时间|缩短",
        "stable": "沿用|不变|原班|不动|维持",
    }[goal]
    return bool(
        re.search(anchor, basis)
        and not re.search("不要|不用|不必|不是|不考虑|还是|或者|优先级", text)
    )


def _refs(s, data, body, known):
    for key, table in (
        ("orderIds", "orders"),
        ("via", "resources"),
        ("avoid", "resources"),
    ):
        ids = data.get(key, [])
        if not isinstance(ids, list):
            raise ValueError("请核对订单或班次编号")
        valid = {row["id"] for row in s[table]}
        for rid in ids:
            business.referenced(rid, body.text, body.order, known)
            if rid not in valid:
                raise ValueError("订单或班次已不存在，请重新选择")


def solve(s, args, body, known, pending, *, asking=False, context_order=""):
    """Keep a validated, scoped request across successive questions, never a ticket."""
    data = args["data"]
    if not isinstance(data, dict) or data.keys() - business.PLAN:
        raise ValueError("请核对重排条件")
    prior = pending["data"] if pending and pending.get("action") == "solve" else {}
    if prior and (
        (
            data.get("orderIds")
            and prior.get("orderIds")
            and data["orderIds"] != prior["orderIds"]
        )
        or (data.get("allOrders") and prior.get("orderIds"))
        or (data.get("orderIds") and prior.get("allOrders"))
    ):
        prior = {}
    for key in ("orderIds", "via", "avoid"):
        known.update(prior.get(key, []))
        if not data.get(key) and prior.get(key):
            data.pop(key, None)
    merged = {**prior, **data}
    if merged.get("maxAdditional") is None:
        merged.pop("maxAdditional", None)
        if prior.get("maxAdditional") is not None:
            merged["maxAdditional"] = prior["maxAdditional"]
    objective = merged.pop("objective", None)
    if body.choice:
        objective = body.choice
    elif not _explicit(objective, body.text, args.get("basis"), bool(prior)):
        objective = (
            prior.get("objective") if pending and pending["field"] == "scope" else None
        )
    if objective:
        merged["objective"] = objective
    all_orders = merged.get("allOrders") is True
    ask_scope = args.get("field") == "scope"
    if (
        context_order
        and not args.get("changeScope")
        and not all_orders
        and not _ALL.search(body.text)
        and (not merged.get("orderIds") or merged["orderIds"] == [context_order])
    ):
        merged["orderIds"] = [context_order]
        known.add(context_order)
        ask_scope = False
    unclear = all_orders == bool(merged.get("orderIds")) or (
        all_orders
        and not prior.get("allOrders")
        and (
            not _ALL.search(body.text)
            or re.search(r"(?:不|别|不要|不是)(?:把|对|按)?(?:所有|全)", body.text)
        )
    )
    if not unclear and not all_orders:
        try:
            _refs(s, {"orderIds": merged["orderIds"]}, body, known)
        except ValueError:
            unclear = True
    if unclear or ask_scope:
        for key in ("orderIds", "allOrders"):
            merged.pop(key, None)
        _refs(s, merged, body, known)
        return ask(
            "scope",
            args.get("question")
            if args.get("field") == "scope"
            else "要重排哪些订单？请发订单编号，多笔可一起发。需要全量调度时请说明「全部订单」。",
            action="solve",
            data=merged,
        )
    _refs(s, {k: merged[k] for k in ("via", "avoid") if k in merged}, body, known)
    ids = merged.get("orderIds", [])
    if not objective or asking:
        if (
            len(ids) == 1
            and core.no_capacity(s, ids[0], merged)
            and core.no_candidate_capacity(s, ids[0], core.candidates(s, ids[0]))
        ):
            raise ValueError(core.NO_CAPACITY)
        if objective:
            # A clarification must never issue a ticket, even if the user has
            # already supplied both fields. Offer the verified goal directly.
            result = ask(
                "objective",
                f"为 {scope_name(merged)} 按「{LABELS[objective]}」生成重排草案吗？",
                action="solve",
                data=merged,
            )
            result["options"] = [o for o in OPTIONS if o["value"] == objective]
            return result
        return ask(
            "objective",
            f"重排 {scope_name(merged)} 时，你希望优先考虑哪一项？",
            action="solve",
            data=merged,
        )
    args["data"] = merged
    return None


def _event_question(data, text):
    spec = core.sim.TYPES.get(data.get("type"))
    kind = data.get("kind")
    if not spec or kind not in spec["fields"][0]["options"]:
        return "具体发生了什么异常？请说明异常类型和受影响的对象。"
    if not data.get("target"):
        return f"这次{kind}影响的是哪个订单、班次、地点或运输方式？"
    if kind == "改址" and not data.get("destination"):
        return "收货地点要改到哪个节点？"
    target = data["target"]
    unit = None
    if kind in ("舱位缩减", "抢舱", "冷库容量不足", "涨价") or spec["id"] == "market":
        unit = "变化比例（%）"
    elif (
        kind in ("港口拥堵", "查验", "清关延误", "单证查验") or spec["id"] == "weather"
    ):
        unit = "每段延误时间（小时）"
    elif kind == "加急":
        unit = "新的送达期限（D+几天）"
    elif kind in ("增量", "减量", "紧急插单"):
        unit = "变动箱数"
    elif kind == "温度超标":
        unit = "超标温差（℃）"
    missing = []
    times = list(
        re.finditer(
            r"([\d.]+|[一二两三四五六七八九十半]+)(?:个)?(天|日|小时|分钟|周)", text
        )
    )
    delay = unit == "每段延误时间（小时）"
    numeric_text = text if delay or kind == "加急" else _without_times(text, times)
    if unit and (
        data.get("value") is None or not _number_given(data["value"], numeric_text)
    ):
        missing.append(unit)
    if kind == "紧急插单" and not (data.get("kgPerBox") and data.get("m3PerBox")):
        missing.append("每箱重量和体积")
    duration = data.get("duration")
    if spec["duration"] and not _duration_given(duration, text, times, delay):
        missing.append("影响持续多久（未定可说「手动解除」）")
    if missing:
        return f"登记 {target} 的{kind}，还需要说明" + "、".join(missing) + "。"


def _without_times(text, times):
    for match in reversed(times):
        text = text[: match.start()] + " " + text[match.end() :]
    return text


def _duration_given(duration, text, times, delay):
    if duration == 0:
        return re.search(
            "长期|永久|直到|另行通知|待解除|手动解除|持续生效|不限期", text
        )
    if duration is None or (delay and len(times) < 2):
        return False
    for match in times:
        hours = {"天": 24, "日": 24, "周": 168, "小时": 1, "分钟": 1 / 60}[match[2]]
        if re.fullmatch(r"[一二两三四五六七八九十半]+", match[1]):
            return True
        if (
            re.fullmatch(r"\d+(?:\.\d+)?", match[1])
            and float(match[1]) * hours == duration
        ):
            return True
    return False


def _number_given(value, text):
    """Require an actual quantity, not digits embedded in an order or service ID."""
    if type(value) not in (int, float):
        return False
    quantities = re.findall(
        r"(?<![a-zA-Z0-9_.-])[-+]?\d+(?:\.\d+)?", text.replace(",", "")
    )
    return any(float(x) == value for x in quantities) or bool(
        re.search(
            r"[一二两三四五六七八九十百千万半]+(?:个)?(?:成|天|小时|元|箱|万|千|百|吨)|百分之|[0-9]+(?:万|千|天|周|成)",
            text,
        )
    )


def missing(args, body, pending, known):
    """Guard values with consequential defaults even if a model skips clarify."""
    action = args["action"]
    data = args["data"]
    if not isinstance(data, dict):
        raise ValueError("请使用字段对象")
    target = data.get("target") if action == "event" else args.get("id", "")
    earlier = ""
    if pending and (
        not pending.get("action")
        or (pending.get("action") == action and pending.get("target") == target)
    ):
        earlier = pending.get("given", "")
        known.update(pending.get("refs", []))
    text = (earlier + "\n" + body.text)[-4800:]
    question = None
    field = "details"
    if action == "event":
        question = _event_question(data, text)
    elif action == "create" and args.get("entity") == "resource" and "p" in data:
        if not data.get("billing") or not re.search(
            "整车按天|每天|天一车|每车每日|每日|车天|日价|元[/／](?:车天|天|箱|批)|一车一天|每辆一天|按批|每批|这批|整批|一批|每趟|每箱|一箱|按箱|全程|总价|包干",
            text,
        ):
            question = "这个运价按什么单位计费？请说明是每车每天、整批全程，还是每箱。"
            field = "billing"
    elif action == "receipt" and (
        not data.get("value")
        or not (_number_given(data["value"], text) or re.search("全部|全额|结清", text))
    ):
        question = (
            "这次实际收到多少元？如果是结清剩余应收款，也可以直接说「全部结清」。"
        )
        field = "amount"
    elif action == "paper":
        if not data.get("name"):
            question = "要更新哪份单证？请说明单证名称和新状态。"
        elif not data.get("status") or not re.search(
            "待提交|没交|未交|提交|交了|已交|核验|核实|审核|审过|通过|异常|有问题|过期|到期|失效",
            text,
        ):
            question = f"请说明{data['name']}的新状态，比如已提交、已核验或异常。"
    elif action == "quote":
        if not (data.get("legs") or data.get("planId")):
            question = "要按哪条线路报价？可以指定班次，或使用这笔订单已批准的方案。"
        elif any(
            data.get(k) and not _number_given(data[k], text) for k in ("fee", "margin")
        ) or (
            not data.get("fee")
            and not data.get("margin")
            and not re.search(
                "原价|成本价?|不加|不收|不另|不含|免收|无额外|仅运费|只算运费|零加价|按运费|按实际运费|0元",
                text,
            )
        ):
            question = "这次按运费原价报价，还是另收服务费或加价？如需加收，请说明各项金额（元）。"
            field = "amount"
    elif action == "lock" and not data.get("legs"):
        question = "要锁定哪条线路？请提供方案序号或完整班次顺序。"
    elif action == "edit":
        business.referenced(target, body.text, body.order, known)
        if not data:
            question = "要修改哪一项，改成什么值？"
        elif args.get("entity") == "order":
            for key, label in (("q", "新的货物箱数"), ("t", "新的送达期限")):
                if key in data and not _number_given(data[key], text):
                    question = f"请说明订单 {target} 的{label}。"
                    break
    if question:
        refs = []
        # Carry over only explicitly referenced/uniquely resolved records.
        for rid in [target, data.get("planId"), *(data.get("legs") or [])]:
            if rid:
                try:
                    business.referenced(rid, body.text, body.order, known)
                except ValueError:
                    continue
                refs.append(rid)
        return ask(field, question, action=action, target=target, given=text, refs=refs)
