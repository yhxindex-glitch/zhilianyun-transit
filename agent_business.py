"""Typed business surface for the model. Never dispatch arbitrary action names or SQL."""

import json
import re
import time
import uuid
import zlib

from fastapi import HTTPException

import core
import agent_preview
import agent_tracking
import business_profiles
import cargo_master
import tariffs
from ai_tools import event_effect, service_fields, service_view, shipment_reports
from cargo_limits import DIMENSIONS, cargo_value, physical
from storage import transaction, dump

NAMES = dict(
    order="订单",
    resource="运力",
    carrier="承运商",
    product="货品",
    client="客户",
    event="异常事件",
    quote="报价",
    document="单证",
    receipt="回款",
    plan="执行方案",
    proposal="待审方案",
    candidate="候选线路",
    history="业务变更",
    event_type="事件类型",
    past="历史运输",
    overview="业务概况",
)
FIELDS = {k: set(v.split()) - {"source"} for k, v in core.FIELDS.items()}
for key in ("client", "order", "product"):
    FIELDS[key].update(cargo_master.CARGO)
    FIELDS[key].add("cold")
for key in ("carrier", "resource"):
    FIELDS[key].update(cargo_master.CAPACITY)
    FIELDS[key].add("cold")
FIELDS["product"].add("clientId")
FIELDS["order"].add("productId")
FIELDS["carrier"].add("dailyRate")
FIELDS["resource"].update(("carrierId", "vehicleCount", "leadDays"))
FIELDS["resource"].difference_update(("used", "exact", "q"))
FIELDS["client"].discard("paid")
PLAN = {"orderIds", "objective", "via", "avoid", "maxAdditional", "allOrders"}
ACTIONS = dict(
    confirm="确认运力",
    solve="生成调度草案",
    approve="批准调度",
    reject="驳回调度",
    quote="生成报价草案",
    receipt="登记回款",
    paper="更新单证",
    cancel="取消订单",
    lock="锁定路线",
    unlock="解除锁定",
    event="登记异常",
    tracking="更新在途进度",
    recover="解除异常",
    delete="删除资料",
    advance="推进演练",
    clock="调整演练时钟",
)
KEYS = {k: set() for k in ACTIONS}
KEYS.update(
    solve=PLAN,
    tracking=agent_tracking.FIELDS,
    approve={"reason"},
    reject={"reason"},
    quote={"fee", "margin", "legs", "planId"},
    receipt={"value", "note"},
    paper={"name", "status", "note"},
    lock={"legs"},
    event={"type", "target", "kind", "value", "duration", "at", "destination", "note", "kgPerBox", "m3PerBox"},
    advance={"hours"},
    clock={"speed"},
)
TARGET = dict(
    confirm="resource",
    approve="proposal",
    reject="proposal",
    quote="order",
    receipt="client",
    paper="order",
    tracking="order",
    cancel="order",
    lock="order",
    unlock="order",
    recover="event",
)
LABELS = dict(
    name="名称",
    goods="货品",
    q="箱数",
    a="起点",
    b="终点",
    t="天数",
    cold="冷链",
    split="允许拆单",
    merge="允许拼单",
    receiver="收货人",
    preference="本单客户偏好",
    p="运费（元）",
    mode="方式",
    unit="按箱计费",
    dailyRate="默认整车日价（元）",
    billing="计费方式",
    vehicleCount="车辆数",
    billableDays="计费天数",
    tripCharge="单车全程费用（元）",
    pending="待确认",
    share="允许共享",
    exact="限定箱数",
    depart="发车日（D+天）",
    leadDays="提前下单天数",
    type="类型",
    used="已占箱数",
    addr="地址",
    amount="交易额（元）",
    num="历史单量",
    due="应收（元）",
    paid="已收（元）",
    date="账期",
    limit="额度（元）",
    level="客户等级",
    productId="货品编号",
    clientId="客户编号",
    carrierId="承运商编号",
    totalKg="整单重量（kg）",
    totalM3="整单体积（m³）",
    kgPerBox="单箱重量（kg）",
    m3PerBox="单箱体积（m³）",
    conditions="发运要求",
    maxKg="载重上限（kg）",
    maxM3="容积上限（m³）",
    availableKg="当前载重上限（kg）",
    availableM3="当前容积上限（m³）",
    loadKg="已配重量（kg）",
    loadM3="已配体积（m³）",
    capabilities="承运能力",
    value="数值",
    note="备注",
    status="状态",
    legs="运力顺序",
    planId="已批准方案",
    kind="具体类型",
    duration="持续小时",
    target="影响对象",
    destination="新目的地",
    fee="服务费（元）",
    margin="加价",
    at="发生时刻（小时）",
    hours="推进小时",
    speed="时钟倍速",
    total="总额（元）",
    via="必经服务",
    avoid="避开服务",
    maxAdditional="追加预算（元）",
    objective="优化目标",
    orderIds="选中订单",
    allOrders="全部订单",
    reason="理由",
    id="编号",
)
READ_FIELDS = set(LABELS) | set(
    "vehicleDays issues phase risk location current load loadKg loadM3 cargoIssues closed hold lock cancel price day order client customer hour affected severity resources end description scope fields changed unassigned stale optimal parts costs action text progress waiting".split()
)


def records(s, entity, oid=""):
    if entity == "overview":
        return [
            {
                **{
                    k: len(s[k])
                    for k in (
                        "orders",
                        "resources",
                        "events",
                        "clients",
                        "carriers",
                        "products",
                        "receipts",
                        "quotes",
                    )
                },
                "activeEvents": sum(e["status"] == "active" for e in s["events"]),
                "pendingOrders": sum(o["phase"] == "pending" for o in s["orders"]),
                "pendingResources": sum(r["pending"] for r in s["resources"]),
                "plan": (s.get("plan") or {}).get("total"),
                "proposal": (s.get("proposal") or {}).get("id"),
            }
        ]
    if entity in ("plan", "proposal"):
        x = s.get(entity)
        if not x:
            return []
        row = {k: v for k, v in x.items() if k in READ_FIELDS and k not in ("costs", "parts")}
        row["vehicleDays"] = tariffs.vehicle_lines(x, oid)[:20]
        row["parts"] = [
            {k: p[k] for k in ("order", "legs", "times", "waiting", "q") if k in p}
            for p in x["parts"]
            if not oid or p["order"] == oid
        ][:20]
        if oid:
            row["costs"] = x["costs"].get(oid)
        return [row]
    if entity == "candidate":
        return core.candidates(s, oid)
    if entity == "event_type":
        return s["catalog"]
    if entity in ("history", "past"):
        return s.get(entity, [])
    if entity not in NAMES:
        raise ValueError("不支持的查询对象")
    return s[entity + "s"]


def cargo_totals(row):
    totals = {}
    for unit, _, load, scale, *_ in DIMENSIONS:
        weight = cargo_value(row.get(unit), unit)
        if weight is not None:
            totals[load.replace("load", "total")] = weight * row["q"] / scale
    return totals


def query(s, args):
    entity = args["entity"]
    oid = args.get("order", "")
    rows = records(s, entity, oid)
    key = args.get("keyword", "").strip().casefold()
    filters = args.get("filters", {})
    if not isinstance(filters, dict) or filters.keys() - READ_FIELDS or len(filters) > 10:
        raise ValueError("筛选参数无效")
    result = []
    for row in rows:
        if oid and entity in ("document", "quote") and row["order"] != oid:
            continue
        if oid and entity == "order" and row["id"] != oid:
            continue
        public = {
            k: v
            for k, v in row.items()
            if (k in READ_FIELDS or entity in ("overview", "event_type", "past"))
            and k not in ("source", "reply")
        }
        if entity == "event":
            public["effect"] = event_effect(row)
        if entity == "resource":
            public = service_view(public)
            public["billing"] = tariffs.mode(row)
            if public["billing"] == "vehicle_day":
                public["billableDays"] = tariffs.days(row["t"] * 24)
                public["tripCharge"] = tariffs.charge(row, 1, row["t"] * 24)
        if entity == "order":
            public.update(reports=shipment_reports(row), eta=row.get("eta"),
                          missedConnection=bool(row.get("missedConnection")))
            if oid or filters.get("id"):
                windows = agent_tracking.windows(s, row["id"])
                public.update(reportable=windows[:10], reportableCount=len(windows))
        if entity in ("order", "quote"):
            public.update(cargo_totals(row))
        if entity == "quote":
            public["legs"] = [leg.get("id") for leg in row["legs"]]
        if any(
            (v not in public[k] if isinstance(public.get(k), list) else public.get(k) != v)
            for k, v in filters.items()
        ):
            continue
        if key and not any(key in str(v).casefold() for v in public.values()):
            continue
        result.append(public)
    offset = core.number(args.get("offset", 0), 0, 100000)
    page = []
    for r in result[offset : offset + 10]:
        if page and len(dump(page)) + len(dump(r)) > 6500:
            break
        page.append(
            {
                k: (v[:300] if isinstance(v, str) else v[:300] if isinstance(v, list) else v)
                for k, v in r.items()
            }
        )
    sums = {
        k: round(sum(r[k] for r in result if type(r.get(k)) in (int, float)), 6)
        for k in ("q", "value", "total", "paid", "due")
        if entity in ("order", "receipt", "quote", "client") and any(k in r for r in result)
    }
    response = dict(entity=entity, count=len(result), offset=offset, rows=page, sums=sums)
    # Attach only safe structured preferences, after filtering. Never search
    # notes or let another profile field change which customer was found.
    profiles = s.get("profiles", {})
    if entity == "overview" and page and profiles:
        page[0]["companyProfile"] = business_profiles.reference(profiles["company"], "company")
    elif entity in ("client", "carrier") and len(result) == 1 and page:
        profile = profiles.get(entity, {}).get(page[0]["id"])
        if profile:
            page[0]["businessProfile"] = business_profiles.reference(profile, entity)
    if entity == "candidate" and core.no_candidate_capacity(s, oid, rows):
        response["warning"] = core.NO_CAPACITY
    return response


def display(v):
    if type(v) is bool:
        return "是" if v else "否"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, list):
        return "、".join(str(x) for x in v) or "无"
    if v is None or v == "":
        return "未设置"
    return str(v)


def referenced(rid, text, selected, known):
    if (
        not isinstance(rid, str)
        or not rid
        or (
            rid != selected
            and rid not in known
            and not re.search(r"(?<![\w.:-])" + re.escape(rid) + r"(?![\w.:-])", text, re.I | re.ASCII)
        )
    ):
        raise ValueError("请先按编号或名称查询并唯一确定目标")


def prepare(s, args, user, body, known, check, *, proposed=None):
    action = args["action"]
    kind = args.get("entity", "")
    rid = args.get("id", "")
    creating = action == "create"
    editing = action == "edit"
    payload = args["data"]
    if not isinstance(payload, dict):
        raise ValueError("请使用字段对象")
    if creating or editing or action == "delete":
        if kind not in FIELDS:
            raise ValueError("请选择业务资料类型")
    if action not in ACTIONS and not (creating or editing):
        raise ValueError("操作不可用")
    if creating:
        if rid:
            raise ValueError("新建资料由系统生成编号")
        rid = core.uid(kind[0].upper())
    target = kind if creating or editing or action == "delete" else TARGET.get(action)
    before = {}
    if target and not creating:
        referenced(rid, body.text, body.order, known)
        before = next((r for r in records(s, target) if r["id"] == rid), None)
        if not before:
            raise ValueError("目标记录不存在")
        if target == "event" and before["status"] != "active":
            raise ValueError("事件未生效或已经解除")
    if not target and rid:
        raise ValueError("此操作不接受独立编号，请核对目标字段")
    allowed = FIELDS[kind] if creating or editing else KEYS[action]
    if payload.keys() - allowed:
        raise ValueError("不支持的字段 " + ", ".join(sorted(payload.keys() - allowed)))
    if "vehicleCount" in payload and not creating:
        raise ValueError("仅新增整车班次时可填写车辆数")
    if (editing or creating) and not payload:
        raise ValueError("请提供要设置的字段")
    if not body.lab and (action in ("advance", "clock") or ("at" in payload and action != "tracking")):
        raise HTTPException(403, "请进入演练管理")
    for field in ("legs", "via", "avoid", "orderIds"):
        if field in payload:
            if not isinstance(payload[field], list) or not all(
                isinstance(x, str) and x for x in payload[field]
            ):
                raise ValueError("编号列表无效")
            for ref in payload[field]:
                referenced(ref, body.text, body.order, known)
    for field in ("productId", "clientId", "carrierId", "planId"):
        if payload.get(field):
            referenced(payload[field], body.text, body.order, known)
    if action == "event":
        if core.sim.TYPES.get(payload.get("type"), {}).get("scope") in ("resource", "order"):
            referenced(payload.get("target"), body.text, body.order, known)
        if not payload.get("kind"):
            raise ValueError("请查询 event_type，指定具体异常类型")
    if action == "solve" and bool(payload.get("orderIds")) == (payload.get("allOrders") is True):
        raise ValueError("必须明确指定非空订单范围，或全量调度")
    actual = kind if creating or editing else action
    data = service_fields(payload, s["hour"]) if actual == "resource" else dict(payload)
    if action == "tracking":
        data = agent_tracking.payload(s, rid, payload, user["name"])
    elif target:
        data["id"] = rid
    if action == "delete":
        data["kind"] = kind
    if action == "solve":
        data["requireComplete"] = payload.get("allOrders") is not True
    check(user, actual, dict(data, rev=s["rev"]))
    with transaction() as db:
        if tuple(db.active()) != (s["scenario"], s["rev"]):
            raise HTTPException(409, "业务资料已更新，请重新提问")
        raw = dict(db.load(s["scenario"]), rev=s["rev"])
    if raw["hour"] != s["hour"]:
        raise HTTPException(409, "运输进度已变化，请重新提问")
    prior = {k: dump(v) for k, v in raw.items()}
    summary = core.apply_change(raw, actual, data)
    after = core.view(raw)
    title = ("新建" if creating else "修改") + NAMES[kind] if creating or editing else ACTIONS[action]
    if action == "delete":
        title += " · " + NAMES[kind]
    if target:
        title += " · " + rid + (" " + before.get("name", "") if before else "")
    changes = []

    def change(label, before, after):
        if creating and before is None:
            return detail(label, after)
        changes.append(dict(label=label, before=display(before), after=display(after)))

    def detail(label, value):
        # A command parameter (or a field on a new record) has no previous
        # value. The workbench presents it outside the before/after columns.
        changes.append(dict(label=label, detail=True, after=display(value)))

    if creating or editing:
        row = core.lookup(after, kind + "s", rid)
        for field in LABELS:
            if field not in allowed:
                continue
            if kind == "resource" and (
                field == "unit" or physical(row) and field in ("q", "used", "exact")
            ):
                continue
            if kind == "resource" and field == "billing":
                a = tariffs.MODES[tariffs.mode(before)] if before else None
                b = tariffs.MODES[tariffs.mode(row)]
                if a != b:
                    change("计费方式", a, b)
            elif field == "preference" and before.get(field) != row.get(field):
                change(
                    LABELS[field],
                    None if creating else business_profiles.GOALS.get(before.get(field), "未指定"),
                    business_profiles.GOALS.get(row.get(field), "未指定"),
                )
            elif before.get(field) != row.get(field):
                label = (
                    "单价（元/车·天）"
                    if field == "p" and tariffs.mode(row) == "vehicle_day"
                    else LABELS[field]
                )
                change(label, before.get(field), row.get(field))
        if (
            kind == "resource"
            and tariffs.mode(row) == "vehicle_day"
            and (creating or "p" in payload or "billing" in payload or "t" in payload)
        ):

            def details(r):
                if r and tariffs.mode(r) == "vehicle_day":
                    return f"{r['p']} 元 × {tariffs.days(r['t'] * 24)} 天 = {tariffs.charge(r, 1, r['t'] * 24)} 元"

            if details(row) != details(before):
                change("单车费用", details(before), details(row))
            if creating:
                change("车辆数", None, payload.get("vehicleCount", 1))
        if not changes:
            raise ValueError("目标记录的这些字段已经相同")
        if kind == "order":
            old_totals, new_totals = cargo_totals(before), cargo_totals(row)
            for field in ("totalKg", "totalM3"):
                if old_totals.get(field) != new_totals.get(field):
                    change(LABELS[field], old_totals.get(field), new_totals.get(field))
            previous_docs = {d["name"]: d["status"] for d in s["documents"] if d["order"] == rid}
            for d in after["documents"]:
                if d["order"] == rid and d["status"] != previous_docs.get(d["name"]):
                    change(d["name"], previous_docs.get(d["name"]), d["status"])
            if before.get("issues") or row.get("issues"):
                change("当前履约风险", before.get("issues"), row["issues"])
        if kind == "resource" and (before.get("cargoIssues") or row.get("cargoIssues")):
            change("装载限制", before.get("cargoIssues", []), row.get("cargoIssues", []))
    elif action == "tracking":
        agent_tracking.changes(s, after, data, change)
    elif action == "event":
        event = after["events"][0]
        if event["status"] == "active":
            summary = f"登记{event['kind']} · {event['target']} · {event['id']}"
        agent_preview.risk_rows(s, after, event, change, detail, LABELS)
    elif action == "recover":
        change("事件状态", "生效中", "已解除")
        agent_preview.risk_rows(s, after, core.lookup(after, "events", rid), change, detail, LABELS)
    elif action == "paper":

        def document(state):
            return next(
                (
                    d
                    for d in state["documents"]
                    if d["order"] == rid and d["name"] == payload["name"]
                ),
                {},
            )

        old, new = document(s), document(after)
        change(payload["name"], old.get("status", "未登记"), new["status"])
        if old.get("note") or new.get("note"):
            change("备注", old.get("note"), new.get("note"))
    elif action == "confirm":
        change("运力状态", "待确认", "已确认")
    elif action == "cancel":
        change("订单状态", agent_preview.phase(before), "已取消")
        allocated = core.parts_by(s["plan"])[rid]
        if allocated:
            change("订单线路", [" → ".join(p["legs"]) for p in allocated], "取消安排")
    elif action == "delete":
        change(NAMES[kind], before["id"] + " · " + before["name"], "删除记录")
    elif action in ("lock", "unlock"):
        change(
            "路线锁定",
            bool(before.get("lock")),
            bool(core.lookup(after, "orders", rid).get("lock")),
        )
    elif action == "receipt":
        client = core.lookup(after, "clients", rid)
        change("已收（元）", before["paid"], client["paid"])
        change(
            "待收（元）",
            round(before["due"] - before["paid"], 2),
            round(client["due"] - client["paid"], 2),
        )
        detail("本次回款（元）", after["receipts"][0]["value"])
        if after["receipts"][0].get("note"):
            detail("备注", after["receipts"][0]["note"])
    elif action == "quote":
        agent_preview.quote_rows(s, after["quotes"][0], change, LABELS)
    elif action == "advance":
        change("演练时刻（小时）", s["hour"], after["hour"])
    elif action == "clock":
        change("时钟倍速", s["speed"], after["speed"])
    if action in ("approve", "reject") and payload.get("reason"):
        detail("理由", str(payload["reason"])[:200])
    if action in ("solve", "approve", "lock"):
        plan = after["proposal" if action == "solve" else "plan"]
        if action == "solve" and proposed is not None:
            proposed.update(plan)
        agent_preview.plan_rows(s, plan, payload, change, detail, LABELS)
    if s["proposal"] and s["proposal"] != after["proposal"]:
        change(
            "原待审方案",
            s["proposal"]["id"] + ("（已失效）" if s["proposal"].get("stale") else ""),
            "已失效"
            if (after["proposal"] or {}).get("stale")
            else (after["proposal"] or {}).get("id", "移出待审"),
        )
        if action == "solve":
            agent_preview.replaced_proposal(s["proposal"], after["proposal"], change)
    patch = {k: v for k, v in raw.items() if dump(v) != prior.get(k)}
    ticket = uuid.uuid4().hex
    expires = int(time.time()) + 600
    with transaction(write=True) as db:
        if tuple(db.active(True)) != (s["scenario"], s["rev"]):
            raise HTTPException(409, "业务资料已更新，请重新提问")
        db.sql(
            "UPDATE agent_actions SET status='expired',draft=NULL WHERE status='pending' AND expires<=?",
            (time.time(),),
        )
        db.sql(
            "INSERT INTO agent_actions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                ticket,
                user["name"],
                user["role"],
                s["scenario"],
                int(body.lab),
                s["rev"],
                s["hour"],
                expires,
                actual,
                summary,
                "pending",
                zlib.compress(dump(dict(patch=patch, data=data)).encode()),
            ),
        )
    return dict(
        ticket=ticket,
        title=title,
        summary=summary,
        changes=changes,
        expires=expires,
        status="pending",
        action=action,
        **(dict(order=rid) if action == "tracking" else {}),
        **(dict(event=event["id"]) if action == "event" else {}),
    )


def consume(body, user, check):
    updated = {}
    with transaction(write=True) as db:
        scenario, rev = db.active(True)
        row = db.sql(
            """SELECT scenario,rev,sim_hour,expires,action,description,status,draft FROM agent_actions
            WHERE ticket=? AND actor=? AND actor_role=? AND lab=?""",
            (body.ticket, user["name"], user["role"], int(body.lab)),
        ).fetchone()
        if not row:
            raise HTTPException(404, "找不到此操作或无权确认")
        name, base, hour, expires, action, summary, status, blob = row
        if status != "pending" or expires <= time.time():
            raise HTTPException(409, "操作已处理或已过期，请重新提问")
        if name != scenario:
            raise HTTPException(409, "已切换工作区，请重新提问")
        status = "cancelled"
        if body.confirm:
            raw = db.load(name)
            if rev != base or raw["hour"] != hour:
                raise HTTPException(409, "数据或运输进度已变化，请重新生成操作预览")
            draft = json.loads(zlib.decompress(blob))
            check(user, action, dict(draft["data"], rev=rev))
            raw.update(draft["patch"])
            rev += 1
            state = core.save(db, raw, rev, action, "聊天确认 · " + user["name"] + " · " + summary)
            if action == "event" and state["events"][0]["status"] == "active":
                from agent_risk import review

                updated = review(state, state["events"][0])
            status = "applied"
        db.sql("UPDATE agent_actions SET status=?,draft=NULL WHERE ticket=?", (status, body.ticket))
    return dict(
        status=status, rev=rev, message=summary if body.confirm else "已取消，业务数据未变更",
        followUp=updated,
    ), action
