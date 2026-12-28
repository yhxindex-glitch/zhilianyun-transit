"""Read-only, evidence-backed comparison of validated single-order plans."""

from collections import Counter, OrderedDict
from concurrent.futures import Future
from dataclasses import dataclass
from hashlib import sha256
import json
import re
import threading
import time
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

import ai_backend as gateway
import core
import decision_profile
import route_tradeoffs
import simulation
from scheduling import handoff_eta, hours

router = APIRouter(prefix="/api/ai", tags=["路线研判"])
_MODES = {"公路", "铁路", "海运", "航空", "仓储", "等待", "装卸"}
_HANDLING = {"防潮", "防震", "易碎", "禁止倒置", "禁止堆叠", "避光", "专车", "温控记录"}
_EVENT_KINDS = {"在途延误"} | {kind for spec in simulation.CATALOG for kind in spec["fields"][0]["options"]}
_CACHE_LIMIT = 128
_CACHE_SECONDS = 600
_cache = OrderedDict()
_inflight = {}
_lock = threading.Lock()


class StrictModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, allow_inf_nan=False, str_strip_whitespace=True
    )


Identifier = Annotated[str, Field(min_length=1, max_length=96)]


class Part(StrictModel):
    q: int = Field(ge=1, le=100000)
    legs: list[Identifier] = Field(min_length=1, max_length=1200)


class Choice(StrictModel):
    id: str = Field(pattern="^[A-Za-z0-9_-]{1,64}$")
    parts: list[Part] = Field(min_length=1, max_length=500)


class Comparison(StrictModel):
    scenario: Identifier
    order: Identifier
    rev: int = Field(ge=0)
    hour: float = Field(ge=0)
    lab: bool = False
    objective: Literal["cost", "fast", "stable"] | None = None
    options: list[Choice] = Field(min_length=1, max_length=3)


def _lane(row):
    return row["name"], row["a"], row["b"], row["mode"]


def _related(event, oid, vehicles):
    """Use actual route exposure, not exposure of a previous plan for this order."""
    if event.get("trackedOrder") and event["trackedOrder"] != oid:
        return False
    target = event.get("target")
    scope = simulation.TYPES.get(event.get("type"), {}).get("scope")
    if scope == "order":
        return target == oid
    if vehicles.keys() & set(event.get("resources", ())):
        return True
    if scope == "mode":
        return any(r["mode"] == target for r in vehicles.values())
    if scope == "location":
        arrival_only = event["type"] == "customs" and event["kind"] != "口岸关闭"
        return any(target == r["b"] or not arrival_only and target == r["a"] for r in vehicles.values())
    return target in vehicles


def completed_services(s, oid):
    """Exclude completed legs from active exposure, keeping the full route for history.

    Match the event projection: an actual report overrides the timetable, even
    when a late vehicle should already have arrived according to the plan.
    """
    done, remaining = set(), set()
    for part in (s.get("plan") or {}).get("parts", []):
        if part["order"] != oid:
            continue
        report = part.get("tracking")
        if report:
            count = report["started"] - int(report["stage"] in ("departed", "moving"))
        else:
            count = sum(end <= s["hour"] for _, end in part["times"])
        done.update(part["legs"][:count])
        remaining.update(part["legs"][count:])
    return done - remaining


def _evidence(s, oid, options):
    resources = core.by_id(s["resources"])
    profile, history = decision_profile.with_lane_history(s, oid, options)
    incidents = sorted(
        (
            e
            for e in s.get("events", ())
            if e["status"] in {"active", "resolved"} and e["at"] <= s["hour"]
        ),
        key=lambda e: (e["status"] == "active", e["at"]),
        reverse=True,
    )
    public = []
    completed = completed_services(s, oid)
    sample = s["scenario"] != "custom" or s.get("sampleData", False)
    customer = profile["customer"]
    label = {
        "returning": f"同客户 {customer['count']} 条记录" if customer["count"] else "暂无履约明细",
        "new": "新客户",
        "unknown": "客户历史不足",
    }[customer["status"]]
    for ordinal, option in enumerate(options, 1):
        vehicles = {rid: resources[rid] for part in option["parts"] for rid in part["legs"]}
        # Two trucks booked on the same carrier, segment and mode share one evidence set.
        lanes = {_lane(service) for service in vehicles.values()}
        delays = [n for lane in lanes for n in history[lane]]
        unfinished = {rid: r for rid, r in vehicles.items() if rid not in completed}
        related = [
            e for e in incidents
            if _related(e, oid, unfinished if e["status"] == "active" else vehicles)
        ]
        active = sum(e["status"] == "active" for e in related)
        public.append(
            dict(
                id=option["id"],
                experience=dict(label=label, reasons=decision_profile.reasons(profile, ordinal)),
                historyCount=len(delays),
                delayedCount=sum(n > 0 for n in delays),
                historySource="sample" if sample else "workspace",
                eventCount=len(related),
                activeCount=active,
                resolvedCount=len(related) - active,
                events=[dict(id=e["id"], kind=e["kind"], status=e["status"]) for e in related[:12]],
            )
        )
    return public, history, profile


def evidence_for(s, oid, options):
    """Local counts remain available without connecting any model."""
    return _evidence(s, oid, options)[0]


def _facts(order, plan, services, history, summary, rank, label):
    parts = [p for p in plan["parts"] if p["order"] == order["id"]]
    if not parts or any(p.get("waiting") for p in parts):
        raise ValueError("方案尚未完整覆盖订单")
    last = max(p["times"][-1][1] for p in parts)
    transfers = []
    reported_delays = []
    modes = Counter()
    lanes = {}
    for p in parts:
        report = p.get("tracking")
        if report:
            handoff = handoff_eta(report, services[report["leg"]])
            reported_delays.append(max(0, handoff - p["times"][report["started"]-1][1]))
        for j, rid in enumerate(p["legs"]):
            row = services[rid]
            mode = row["mode"] if row["mode"] in _MODES else "其他"
            modes[mode] += 1
            if j and row.get("depart") is not None and (not report or j >= report["started"]):
                arrival = handoff if report and j == report["started"] else p["times"][j - 1][1]
                transfers.append(p["times"][j][0] - arrival)
            lane = _lane(row)
            if lane not in lanes:
                records = history[lane]
                lanes[lane] = dict(
                    mode=mode,
                    completed=len(records),
                    delayed=sum(v > 0 for v in records),
                    maxDelayDays=max([0, *records]),
                )
    # No raw names, identifiers, text notes, fees, coordinates, goods, or customer references.
    return dict(
        id=label,
        costRank=rank,
        slackHours=round(order["t"] * 24) - last,
        batches=len(parts),
        modes=dict(modes),
        minConnectionHours=min(transfers, default=None),
        reportedDelayHours=max(reported_delays, default=None),
        maxTransfers=max(len(p["legs"]) - 1 for p in parts),
        lanes=list(lanes.values())[:24],
        historyCount=summary["historyCount"],
        delayedCount=summary["delayedCount"],
        eventCount=summary["eventCount"],
        activeCount=summary["activeCount"],
        events=[
            dict(kind=e["kind"], status=e["status"])
            for e in summary["events"]
            if e["kind"] in _EVENT_KINDS
        ],
    )


_PROMPT = """你是运输调度风险研判员。只调用一次 recommend_route，选择给出的可执行方案之一，逐方案说明具体风险与建议。禁止选择列表以外的方案或执行任何业务操作。
costRank 从低到高表示本单实际成本排名，slackHours 是最晚一批到达后的交期余量，minConnectionHours 是衔接固定班次的最短换乘余量，空值表示无此衔接。当前异常已经计入班次时间和费用，不要重复加算。
reportedDelayHours 表示有上报的区段相对原排程的晚到小时数，空值表示没有上报。接续余量已经考虑到站更新。已发运区段不可改派，只能建议调整未发运的区段。
historyCount 是同承运商、同起止点、同方式已完成的历史区段记录数，delayedCount 是其中延误数。lanes 提供分段记录，最多展示前二十四组。events 中 active 表示当前异常，resolved 表示已经解除，仅作历史参考。sample 表示样例场景。没有历史时说明资料不足，不能假定准时。样本少时谨慎，不把历史比例说成未来概率。不能虚构事件、天气或外部消息。
根据交期、换乘余量、异常、历史延误与成本综合权衡，结合冷藏等条件，给出可执行的复核或预防建议。仅有一个方案也要明确它的风险。逐项 reason 用一两句简短中文，推荐理由说明关键取舍。
tradeoffs 列出从 base 改选 option 的机会。costDeltaPct 为本单成本变化百分比，空值表示原成本为零，arrivalDelta 为整单送达时间变化小时，负数表示更早送达。不要将成本变化直接当作客户报价。结合交期余量、风险和接续条件主动判断是否值得和客户沟通。为每条机会在 discussions 中按其 id 给一句具体沟通建议。faster 问提前收货的价值与加急预算，cheaper 确认能否稍晚收货再核价，better 说明可改善什么。若不值得，说明原因和建议。仍有在途风险或没有余量时先提示复核。不得代替客户做决定或承诺报价和到货时间。
编号只填在 id 字段。所有 reason 和 advice 中不要写数字、字母、编号、金额、概率或网址，页面会单列原始数据。
""" + decision_profile.GUIDANCE + """
customerProfile.routes 中的 ordinal 与候选方案顺序一一对应。比较方案时优先核对该路线上的同客户和同货品履约表现，再用相似货品经验补充。客户无可用历史时，明确说明同货品或相似货品记录的适用范围。没有同类经验时以本单交期、衔接余量和已知风险为依据。
objective 是调度员本次明确指定的优化目标，空表示未指定。结合本单偏好、客户画像和本公司履约压力挑选建议路线，并在 reason 中说明影响取舍的关键点。推荐路线包含承运商画像时，另在 carrierAdvice 给出联系承运商应核实的具体事项。不要在面向客户的 discussions 中提及内部要求。
handling 表示本单标准发运条件。otherHandlingCount 是自定义条件数，不能猜测具体要求。候选已校验本单约束，仍需结合货物要求衡量转运次数和接续余量。
推荐理由应指出本次取舍用到的客户或货品证据及局限，沟通建议应当结合这些证据。客户等级、曾用路线、历史延误不能证明其价格偏好或接受延期的意愿。禁止据此放宽运输条件、擅自加价或承诺变更交期。"""


def _tool(labels, opportunities):
    option = {"type": "string", "enum": labels}
    reason = {"type": "string", "description": "仅中文短句，不写数字、字母和编号"}
    tool = dict(
        type="function",
        function=dict(
            name="recommend_route",
            description="提交一个推荐和每个候选方案的研判。只给建议，不执行。",
            parameters=dict(
                type="object",
                additionalProperties=False,
                required=["recommendedId", "reason", "assessments"],
                properties=dict(
                    recommendedId=option,
                    reason=reason,
                    carrierAdvice=dict(type="string", description="向推荐路线的承运商核实什么，仅中文短句，不含编号和金额"),
                    assessments=dict(
                        type="array",
                        items=dict(
                            type="object",
                            additionalProperties=False,
                            required=["id", "level", "reason"],
                            properties=dict(
                                id=option,
                                level=dict(type="string", enum=["高", "中", "低", "未知"]),
                                reason=reason,
                            ),
                        ),
                    ),
                ),
            ),
        ),
    )
    if opportunities:
        params = tool["function"]["parameters"]
        # A provider may omit discussion text. Keep any validated risk report
        # useful, and mark only returned discussion text as model-generated.
        params["properties"]["discussions"] = dict(
            type="array",
            description="逐条给出业务员与客户沟通的建议，每个对比编号只出现一次。",
            items=dict(
                type="object",
                additionalProperties=False,
                required=["id", "advice"],
                properties=dict(id=dict(type="string", enum=opportunities), advice=reason),
            ),
        )
    return tool


class Assessment(StrictModel):
    id: str
    level: Literal["高", "中", "低", "未知"]
    reason: str = Field(min_length=1, max_length=240)


class Discussion(StrictModel):
    id: str
    advice: str = Field(min_length=1, max_length=150)


class Report(StrictModel):
    recommendedId: str
    reason: str = Field(min_length=1, max_length=240)
    carrierAdvice: str = Field(default="", max_length=180)
    assessments: list[Assessment] = Field(min_length=1, max_length=3)
    discussions: list[Discussion] = Field(default_factory=list, max_length=6)


def _check_reason(reason, facts):
    if re.search(r"[a-zA-Z\d<>]", reason) or not re.search(r"[\u4e00-\u9fff]", reason):
        raise ValueError("模型理由包含无依据的编号或数字")
    kinds = {e["kind"] for f in facts for e in f["events"]}
    # Asking about a rush budget is not a claim that an expedited-order
    # event actually occurred. Still reject unsupported incident reports.
    claims = re.sub(r"加急(?=预算|费|报价|价格|成本|差价|意愿|需求)", "", reason)
    if any(kind in claims and kind not in kinds for kind in _EVENT_KINDS):
        raise ValueError("未找到对应的异常记录")


def _validate(message, facts, ids, opportunities):
    (call,) = message["tool_calls"]
    report = Report.model_validate(json.loads(call["function"]["arguments"]))
    labels = {f["id"]: f for f in facts}
    if report.recommendedId not in ids or Counter(a.id for a in report.assessments) != Counter(
        ids.keys()
    ):
        raise ValueError("模型推荐与本次候选不符")
    _check_reason(report.reason, facts)
    if report.carrierAdvice:
        _check_reason(report.carrierAdvice, [labels[report.recommendedId]])
    assessments = []
    for row in report.assessments:
        _check_reason(row.reason, [labels[row.id]])
        assessments.append(dict(id=ids[row.id], level=row.level, reason=row.reason))
    discussions = {}
    for item in report.discussions:
        row = opportunities.get(item.id)
        if not row or item.id in discussions:
            raise ValueError("沟通建议与本次对比不符")
        _check_reason(item.advice, [labels[row["base"]], labels[row["option"]]])
        discussions[item.id] = item.advice
    return dict(
        recommendedId=ids[report.recommendedId],
        carrierAdvice=report.carrierAdvice,
        reason=report.reason,
        assessments=assessments,
        discussions=discussions,
    )


def _analyze(cfg, actor, inputs, ids):
    if not gateway._slots.acquire(False):
        raise HTTPException(429, "研判任务较多，请稍后重试")
    try:
        receipts = []
        opportunities = {r["id"]: r for r in inputs["tradeoffs"]}
        response = gateway.call_model(
            cfg,
            actor,
            "risk",
            [dict(role="system", content=_PROMPT), dict(role="user", content=gateway.dumps(inputs))],
            tools=[_tool(list(ids), list(opportunities))],
            require_tools=True,
            validator=lambda message: _validate(message, inputs["options"], ids, opportunities),
            receipts=receipts,
        )
        return dict(**response, requests=receipts, model=cfg["bindings"].get("risk") or cfg["model"])
    except gateway.ModelError as exc:
        raise HTTPException(exc.status, str(exc)) from None
    finally:
        gateway._slots.release()


def _once(key, timeout, work):
    """A second tab, remount or refresh shares the in-progress request and its audited receipt."""
    with _lock:
        prior = _cache.get(key)
        if prior and prior[0] > time.monotonic():
            _cache.move_to_end(key)
            return prior[1], True
        future = _inflight.get(key)
        leader = future is None
        if leader:
            future = _inflight[key] = Future()
    if not leader:
        try:
            return future.result(timeout=timeout + 3), True
        except TimeoutError:
            raise HTTPException(504, "风险研判超时，请稍后重试") from None
    try:
        report = work()
        with _lock:
            _cache[key] = (time.monotonic() + _CACHE_SECONDS, report)
            _cache.move_to_end(key)
            while len(_cache) > _CACHE_LIMIT:
                _cache.popitem(last=False)
        future.set_result(report)
        return report, False
    except Exception as exc:
        future.set_exception(exc)
        raise
    finally:
        with _lock:
            _inflight.pop(key, None)


def _check_snapshot(s, body):
    if (s["scenario"], s["rev"], s["hour"]) != (body.scenario, body.rev, body.hour):
        raise HTTPException(409, "订单、运力或运输进度已变化，请重新规划")


@dataclass
class VerifiedChoices:
    ids: dict
    evidence: list
    tradeoffs: dict
    inputs: dict


def verified_choices(s, body):
    """Price and validate every option on this snapshot before sharing any facts."""
    from route_planning import validate_choice

    options = [item.model_dump() for item in body.options]
    ids = {f"R{i + 1}": o["id"] for i, o in enumerate(options)}
    if len(set(ids.values())) != len(ids):
        raise HTTPException(400, "候选方案编号重复")
    try:
        order = core.lookup(s, "orders", body.order)
        plans = [validate_choice(s, body.order, o["parts"]) for o in options]
        prices = [p["costs"][body.order] for p in plans]
        for item, price, plan in zip(options, prices, plans, strict=True):
            item.update(cost=price, arrival=max(
                p["times"][-1][1] for p in plan["parts"] if p["order"] == body.order
            ))
        summaries, history, profile = _evidence(s, body.order, options)
        services = core.by_id(s["resources"])
        facts = [
            _facts(order, p, services, history, e, 1 + sum(cost < price for cost in prices), label)
            for p, e, price, label in zip(plans, summaries, prices, ids)
        ]
        for summary, fact in zip(summaries, facts, strict=True):
            summary.update(slackHours=fact["slackHours"], minConnectionHours=fact["minConnectionHours"])
    except (TypeError, KeyError, ValueError, IndexError, OverflowError) as exc:
        raise HTTPException(
            400, str(exc) if isinstance(exc, ValueError) else "请核对订单与完整班次安排"
        ) from None
    deadline = hours(order["t"])
    priced = [
        dict(id=o["id"], cost=price, arrival=deadline - fact["slackHours"])
        for o, price, fact in zip(options, prices, facts, strict=True)
    ]
    comparisons = route_tradeoffs.by_base(priced, deadline, summaries)
    # Only relative changes go to the provider. Fees, internal IDs and our
    # local discussion text never enter the model request.
    opportunities = []
    for rows in comparisons.values():
        for row in rows:
            row["id"] = f"T{len(opportunities) + 1}"
            opportunities.append(dict(
                id=row["id"],
                base=f"R{row['baseOrdinal']}",
                option=f"R{row['ordinal']}",
                kind=row["kind"],
                arrivalDelta=row["arrivalDelta"],
                costDeltaPct=row["costDeltaPct"],
            ))
    conditions = set(order.get("conditions") or ())
    inputs = dict(
        sample=summaries[0]["historySource"] == "sample", cold=bool(order.get("cold")),
        handling=sorted(conditions & _HANDLING), otherHandlingCount=len(conditions - _HANDLING),
        options=facts, tradeoffs=opportunities, customerProfile=profile,
        objective=body.objective,
    )
    return VerifiedChoices(ids, summaries, comparisons, inputs)


@router.post("/route-risk")
def compare(body: Comparison, request: Request):
    user = request.state.user
    if user["role"] not in {"admin", "operator"} or body.lab and user["role"] != "admin":
        raise HTTPException(403, "当前账号无权进行该路线研判")
    s = core.state()
    _check_snapshot(s, body)
    checked = verified_choices(s, body)
    inputs = checked.inputs
    cfg = gateway.require_service()
    model = cfg["bindings"].get("risk") or cfg["model"]
    # Keep the request out of the cache. In particular do not retain raw workspace IDs.
    key = sha256(
        gateway.dumps(
            [
                user["name"],
                user["role"],
                cfg.get("version"),
                model,
                body.model_dump(),
                inputs,
            ]
        ).encode()
    ).digest()
    result, cached = _once(key, cfg["timeout"], lambda: _analyze(cfg, user["name"], inputs, checked.ids))
    _check_snapshot(core.state(), body)
    for rows in checked.tradeoffs.values():
        for row in rows:
            if text := result["discussions"].get(row["id"]):
                row["modelAdvice"] = text
    return dict(**result, cached=cached, evidence=checked.evidence, rev=body.rev,
                hour=body.hour, tradeoffsByBase=checked.tradeoffs)
