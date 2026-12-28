"""Resolve a conversational progress report against the approved shipment.

Only the tracking service can advance an order. This module supplies the same
report parameters as the tracking form, plus human-readable confirmation data.
"""

import re

import core
from scheduling import parts_by
from tracking import INCIDENTS, STAGES


FIELDS = {
    "batch",
    "leg",
    "stage",
    "position",
    "at",
    "eta",
    "etaInHours",
    "lateHours",
    "atAgoHours",
    "lat",
    "lon",
    "note",
    "incident",
    "reference",
}
GUIDANCE = """
在途回报属于业务操作。查询状态、询问是否到货、假设延误只查 order，不修改。用户陈述真实回报或要求登记，例如“司机刚从上海发车”“车到嘉兴了”“在沪杭高速，还要两小时到”“客户已签收”，用 prepare(action="tracking", id=订单号, data=回报字段)。不能用 edit 修改状态，也不要转到其他页面。已确定为物流回报时，即使缺状态、位置或批次也必须用 prepare tracking 传已明确的字段，data 可以为空对象，系统负责按执行方案追问。用户还在补充 pendingClarification.action=tracking 的信息时继续该操作，换话题则停止。
先查 order。reportable 是每批当前允许上报的区段和状态，reports 是最近回报。整单签收需全部批次签收。id 缺失可用所选订单。batch 从 1 开始，只有用户提供时才填 batch 或 leg，绝不能替用户选第一批。不能传 actor、planId、scenario 或其他身份字段。
stage 只可取 departed 已发车、moving 运输中、arrived 已到站、signed 客户已签收。到达终点不代表签收，预计将到不代表已到。position 按原话传实际位置，不能把途经地或预计目的地当当前位置。经纬度分别传 lat、lon。只说车在路上但位置不明时不要猜地点。incident 仅明确发生设备故障、制冷故障、道路封闭、铁路中断、机场停航时填写，堵车不是封路。其他说明填 note，外部回传单号用 reference。
currentHour 是业务时钟，从 D+0 起算。没说发生时间就省略 at，不要拿发车计划时间当实际回报。发生时刻 at 和本段预计到站 eta 用绝对小时（D+2 03:30 为 51.5）。几小时前发生用 atAgoHours。还要 N 小时到用 etaInHours=N，比计划晚 N 小时到用 lateHours=N。三种预计时间只能传一种，不要替用户编造时间。整单交付预计不可冒充中间站预计。若表达有多种理解需先询问。不要把“预计到达”记录为 arrived。
"""


def windows(s, oid):
    """Current reportable leg for each batch, using real reports before time estimates."""
    order = core.lookup(s, "orders", oid)
    if order.get("cancel"):
        return []
    resources = core.by_id(s["resources"])
    result = []
    for number, part in enumerate(parts_by(s.get("plan"))[oid], 1):
        old = part.get("tracking")
        if old and old["stage"] == "signed":
            continue
        if old:
            idx = old["started"] - 1
        else:
            idx = max(0, sum(t[0] < s["hour"] for t in part["times"]) - 1)
        stopped = old and old["stage"] == "arrived"
        if stopped and idx + 1 < len(part["legs"]):
            idx += 1
            old = None
        rid = part["legs"][idx]
        service = resources[rid]
        final = (
            idx + 1 == len(part["legs"])
            and not part.get("waiting")
            and service["b"] == order["b"]
        )
        stages = [] if old and stopped else ["moving", "arrived"]
        if not old:
            stages.insert(0, "departed")
        if final:
            stages.append("signed")
        if stages:
            start, due = part["times"][idx]
            result.append(
                dict(
                    batch=number,
                    leg=rid,
                    a=service["a"],
                    b=service["b"],
                    q=part["q"],
                    stages=stages,
                    start=start,
                    due=due,
                )
            )
    return result


def _moment(value):
    if value is None:
        return None
    day, minutes = divmod(round(value * 60), 1440)
    return f"D+{day} {minutes // 60:02d}:{minutes % 60:02d}"


def _time(data, absolute, relative, base, sign=1):
    if relative not in data:
        return
    if absolute in data:
        raise ValueError("同一时间提供了多种说法，请确认具体时刻。")
    data[absolute] = base + sign * core.number(data.pop(relative), 0, 2400000, False)


def payload(s, oid, fields, actor):
    """Bind order, plan, scenario and authenticated identity exclusively on the server."""
    data = dict(fields)
    valid = windows(s, oid)
    if not valid:
        raise ValueError("没有可上报的在途批次，请核对执行方案和签收记录。")
    choices = [
        w
        for w in valid
        if w["batch"] == data.get("batch", w["batch"])
        and w["leg"] == data.get("leg", w["leg"])
    ]
    if len(choices) != 1:
        raise ValueError("请明确要上报的批次和当前班次。")
    w = choices[0]
    if data.get("stage") not in w["stages"]:
        raise ValueError("回报状态与当前区段不符，请核对运输进度。")
    if data["stage"] in ("arrived", "signed") and any(
        k in data for k in ("eta", "etaInHours", "lateHours")
    ):
        raise ValueError("已到站或签收应填写实际发生时间，请核对本次回报。")
    _time(data, "at", "atAgoHours", s["hour"], -1)
    prev = parts_by(s["plan"])[oid][w["batch"] - 1].get("tracking") or {}
    at = core.number(
        data.get("at", max(s["hour"], prev.get("at", 0))), 0, 2400000, False
    )
    _time(data, "eta", "etaInHours", at)
    _time(data, "eta", "lateHours", w["due"])
    data.update(
        scenario=s["scenario"],
        planId=s["plan"]["id"],
        order=oid,
        actor=actor,
        batch=w["batch"],
        leg=w["leg"],
        at=at,
    )
    return data


def _batch_given(w, text):
    n = w["batch"]
    han = "〇一二三四五六七八九十"[n] if n <= 10 else None
    return bool(
        re.search(rf"(?:(?<!\d){n}\s*批|批次\s*{n}(?!\d))", text)
        or (han and f"第{han}批" in text)
    )


def _stage_options(w):
    return [
        dict(label=STAGES[k], value=k, description=f"{w['leg']} · {w['a']} → {w['b']}")
        for k in w["stages"]
    ]


def _needs_stage_check(stage, given):
    """Reject unsupported transitions even when a model fills a missing stage."""
    if stage == "departed":
        return not re.search(
            r"发车|出发|发运|发货|启运|出库|开车|启程|起运|起飞|起航|开船|驶离|离开|出站|启航",
            given,
        ) or re.search(
            r"(?:还没|未|没有|预计|计划|准备|将要|明天|取消|等待|待).{0,5}(?:发车|出发|发运|发货|启运|出库|起飞|开船)",
            given,
        )
    if stage == "arrived":
        return not re.search(r"到|抵达|进站|入站|进港|靠港|落地", given) or (
            re.search(
                r"(?:还没|尚未|未能|还未|没有|没|预计|将要|即将|快要|准备|还要|还有|大概|明天|后天).{0,12}(?:到|抵达)|(?:小时|分钟)后到",
                given,
            )
            and not re.search(r"已(?:经)?(?:到|抵达)|实际到达|刚(?:刚)?到", given)
        )
    if stage == "signed":
        return not re.search(
            r"签收|签了|收货(?!人|方|地址|地点)|收到货|已收件|已收妥", given
        ) or re.search(
            r"(?:未|没|没有|拒绝|待|预计|准备|等待|能否|是否).{0,4}(?:签收|签字|签了|收货|收到货)|拒签|签收了?[吗么没]",
            given,
        )
    return False


def prepare(s, args, user, body, known, check, pending):
    from agent_business import prepare as preview, referenced

    prior = pending if pending and pending.get("action") == "tracking" else {}
    rid = args.get("id") or prior.get("target") or body.order or ""
    if prior.get("target") and rid != prior["target"]:
        prior = {}
    fields = args["data"]
    if not isinstance(fields, dict) or fields.keys() - FIELDS:
        raise ValueError("在途回报包含不支持的字段，请只提供物流信息。")
    data = dict(prior.get("data", {}))
    fields = {k: v for k, v in fields.items() if v is not None and v != ""}
    if body.choice:
        if prior["missing"] == "batch":
            fields["batch"] = int(body.choice)
        elif prior["missing"] == "stage":
            fields["stage"] = body.choice
        elif prior["missing"] == "incident" and body.choice != "none":
            fields["incident"] = body.choice
    if fields.get("stage") in ("arrived", "signed") and (
        fields["stage"] != data.get("stage") or prior.get("missing") == "details"
    ):
        for key in (
            "eta",
            "lateHours",
            "etaInHours",
            "incident",
            "position",
            "lat",
            "lon",
        ):
            data.pop(key, None)
    # A correction to a reported time replaces the old form of that time.
    for group in (("eta", "lateHours", "etaInHours"), ("at", "atAgoHours")):
        if not fields.keys().isdisjoint(group):
            for key in group:
                data.pop(key, None)
    data.update(fields)
    given = (prior.get("given", "") + "\n" + body.text).strip()[-4800:]

    def ask(message, missing, options=()):
        return None, dict(
            field="tracking",
            action="tracking",
            question=message,
            missing=missing,
            target=rid,
            data=data,
            given=given,
            options=list(options),
        )

    if prior.get("target") == rid:
        known.add(rid)
    try:
        referenced(rid, body.text, body.order, known)
        order = core.lookup(s, "orders", rid)
    except ValueError:
        rid = ""
        return ask("要更新哪笔订单的运输进度？请告诉我订单编号。", "order")
    batches = windows(s, rid)
    if not batches:
        if order.get("cancel"):
            reason = "已取消"
        elif not parts_by(s.get("plan"))[rid]:
            reason = "还没有已批准的运输安排，请先完成调度审批"
        elif order["phase"] == "delivered":
            reason = "所有批次都已签收"
        else:
            reason = "没有可继续上报的班次，请先核对接续安排"
        return ask(f"{rid} {reason}。请核对订单编号。", "order")

    def batch_options():
        return [
            dict(
                value=str(w["batch"]),
                label=f"第 {w['batch']} 批 · {w['leg']}",
                description=f"{w['a']} → {w['b']} · {w['q']} 箱",
            )
            for w in batches[:10]
        ]

    eligible = [
        w
        for w in batches
        if data.get("batch", w["batch"]) == w["batch"]
        and data.get("leg", w["leg"]) == w["leg"]
    ]
    if len(batches) > 1 and len(eligible) == 1:
        w = eligible[0]
        by_leg = (
            data.get("leg")
            and re.search(
                rf"(?<![\w.:-]){re.escape(w['leg'])}(?![\w.:-])", given, re.I | re.ASCII
            )
            and sum(x["leg"] == w["leg"] for x in batches) == 1
        )
        if not (
            _batch_given(w, given)
            or by_leg
            or prior.get("data", {}).get("batch") == w["batch"]
            or (prior.get("missing") == "batch" and body.text == str(w["batch"]))
        ):
            eligible = []
    if len(eligible) != 1:
        data.pop("batch", None)
        data.pop("leg", None)
        return ask(
            f"{rid} 要上报的是哪一批、哪个班次？请按当前执行安排选择。",
            "batch",
            batch_options(),
        )
    w = eligible[0]
    data.update(batch=w["batch"], leg=w["leg"])
    stage = data.get("stage")
    prefix = f"{rid} 第 {w['batch']} 批 · {w['leg']}（{w['a']} → {w['b']}）"
    if stage not in w["stages"]:
        data.pop("stage", None)
        return ask(f"{prefix}，请确认当前的运输状态。", "stage", _stage_options(w))
    confirmed = body.choice and prior.get("missing") == "stage"
    evidence = body.text if prior.get("missing") == "stage" else given
    if not confirmed and _needs_stage_check(stage, evidence):
        data.pop("stage", None)
        data.pop("position", None)
        question = {
            "departed": "请确认是否已实际发车。",
            "arrived": "现在仍在运输中，还是已经到站？",
            "signed": "货物已经由收货人签收了吗？到站和签收需要分开记录。",
        }[stage]
        return ask(
            f"{prefix}，{question}",
            "stage",
            _stage_options(w),
        )
    position = data.get("position", "")
    if not isinstance(position, str):
        raise ValueError("位置请用地名或经纬度表示")
    wrong_stop = position and w["b"] not in position and position not in w["b"]
    if stage in ("arrived", "signed") and (
        wrong_stop
        or (
            not confirmed
            and w["b"] not in evidence
            and re.search(rf"(?:到达?|抵达)\s*{re.escape(w['a'])}", evidence)
        )
    ):
        data.pop("position", None)
        data.pop("stage", None)
        return ask(
            f"{prefix}，上报位置与本段终点不符。请核对到站地点和状态。",
            "stage",
            _stage_options(w),
        )
    if ("lat" in data) != ("lon" in data):
        return ask(f"{prefix}，请同时提供纬度和经度。", "position")
    if "lat" in data:
        supplied = {float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", given)}
        if any(
            type(data[k]) not in (float, int) or data[k] not in supplied
            for k in ("lat", "lon")
        ):
            data.pop("lat")
            data.pop("lon")
            return ask(
                f"{prefix}，请核对定位的经纬度，或直接提供当前位置。", "position"
            )
    if (
        stage == "moving"
        and "lat" not in data
        and (not position or position not in given)
    ):
        data.pop("position", None)
        return ask(
            f"{prefix}，车辆或货物现在在哪里？请提供当前位置或经纬度。", "position"
        )
    incident = data.get("incident")
    if incident and (not isinstance(incident, str) or incident not in INCIDENTS):
        data.pop("incident")
        return ask(
            f"{prefix}，请说明具体异常。普通拥堵可记录为备注并补充预计到站时间。",
            "incident",
        )
    if (
        incident
        and not (body.choice and prior.get("missing") == "incident")
        and (
            incident not in given
            or re.search(rf"(?:未|没|并非|不是|可能|预计|无).{{0,5}}{incident}", given)
        )
    ):
        data.pop("incident")
        return ask(
            f"{prefix}，是否确认发生了{incident}？登记异常可能影响同班次的其他订单。",
            "incident",
            [
                dict(label="仅上报进度", value="none"),
                dict(label=f"同时登记{incident}", value=incident),
            ],
        )
    args.update(action="tracking", id=rid, data=data)
    try:
        op = preview(s, args, user, body, known, check)
    except ValueError as exc:
        return ask(f"{prefix}，{str(exc).rstrip('。')}。请核对后补充。", "details")
    return op, None


def changes(s, after, p, change):
    oid, batch = p["order"], p["batch"]
    previous = parts_by(s["plan"])[oid][batch - 1]
    prev = previous.get("tracking") or {}
    parts = parts_by(after["plan"])[oid]
    now = parts[batch - 1]["tracking"]
    leg = core.lookup(s, "resources", now["leg"])
    old_order, order = (core.lookup(state, "orders", oid) for state in (s, after))
    old_leg = core.lookup(s, "resources", prev["leg"]) if prev else leg
    change(
        "运输批次",
        f"第 {batch} 批 · {previous['q']} 箱",
        f"第 {batch} 批 · {parts[batch - 1]['q']} 箱",
    )
    change(
        "本次区段",
        f"{old_leg['a']} → {old_leg['b']} · {old_leg['id']}",
        f"{leg['a']} → {leg['b']} · {leg['id']}",
    )
    change("运输状态", prev.get("label", "尚未回报"), now["label"])
    change("回报时间", _moment(prev.get("at")) or "尚未回报", _moment(now["at"]))
    change("当前位置", prev.get("position", "尚未回报"), now["position"])
    if "lat" in now:
        change(
            "经纬度", "已回传定位" if "lat" in prev else "尚未回报", f"{now['lon']}, {now['lat']}"
        )
    if now["stage"] in ("moving", "departed"):
        label = "本段预计到站" if now["etaReported"] else "本段预计到站（推算）"
        due = previous["times"][previous["legs"].index(now["leg"])][1]
        prior = _moment(prev["eta"]) if prev.get("leg") == now["leg"] else "计划 " + _moment(due)
        change(label, prior, _moment(now["eta"]))
    for key, label in (
        ("incident", "在途异常"),
        ("note", "回报备注"),
        ("reference", "回传单号"),
    ):
        if now.get(key):
            change(label, prev.get(key) or "无", now[key])

    def eta(o):
        if o.get("missedConnection"):
            return "错过接续，需重新规划"
        if "待安排接续运输" in o.get("issues", []):
            return "待安排接续运输"
        return _moment(o.get("eta"))

    if now["stage"] == "signed":
        count = sum(x.get("tracking", {}).get("stage") == "signed" for x in parts)
        change("签收进度", f"{count - 1}/{len(parts)} 批", f"{count}/{len(parts)} 批")
    if order["phase"] != "delivered":
        change("整单预计到达", eta(old_order), eta(order))

    def alerts(state):
        o = core.lookup(state, "orders", oid)
        events = [e["kind"] for e in state["events"] if e["id"] in o["affected"]]
        return list(dict.fromkeys([*events, *o["issues"]])) or ["无"]

    change("履约风险", alerts(s), alerts(after))
    if now.get("incident"):
        others = sorted(
            {
                ref
                for event in after["events"]
                if event["id"] in now["events"]
                for ref in event.get("affected", [])
                if ref != oid
            }
        )
        if others:
            already = {
                ref
                for event in s["events"]
                if event["status"] == "active" and now["leg"] in event["resources"]
                for ref in event["affected"]
                if ref in others
            }
            change("同班次其他受影响订单", sorted(already), others)
