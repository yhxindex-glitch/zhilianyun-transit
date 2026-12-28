"""Customer ledgers, verifiable quotes and shipment paperwork."""

import csv
import cargo_master
import tariffs
import io
import json
import uuid
from decimal import Decimal, InvalidOperation
from scheduling import candidates, parts_by, started


def seed(s):
    s.setdefault("quotes", [])
    s.setdefault("receipts", [])
    s.setdefault("documents", [])
    for c in s["clients"]:
        for k in ("due", "paid", "amount", "num"):
            c.setdefault(k, 0)
        c.setdefault("limit", 100000)
    existing = {(d["order"], d["name"]) for d in s["documents"]}
    allocated = parts_by(s.get("plan"))
    for o in s["orders"]:
        if o.get("cancel"):
            continue
        pending = (
            o["id"] == "B01"
            or s.get("scenario") == "custom"
            or bool(s.get("plan"))
            and o["id"] not in allocated
        )
        for label in ("装箱单", "商业发票", "报关资料"):
            if (o["id"], label) in existing:
                continue
            s["documents"].append(
                dict(
                    order=o["id"],
                    name=label,
                    status="待提交" if pending else "已核验",
                    note="待业务核实" if s.get("scenario") == "custom" else "场景初始化 · 模拟记录",
                )
            )


def amount(n):
    try:
        v = Decimal(str(n))
        if not v.is_finite() or not 0 <= v <= 100000000 or v.quantize(Decimal("0.01")) != v:
            raise ValueError
        return float(v)
    except (ValueError, InvalidOperation):
        raise ValueError("请输入有效金额，最多保留两位小数") from None


def get(rows, key):
    return next((x for x in rows if x.get("id") == key), None)


def quote_segment(r, start, end, rate, price, **info):
    return dict(
        id=r["id"],
        name=r["name"],
        a=r["a"],
        b=r["b"],
        mode=r["mode"],
        start=start,
        end=end,
        day=end / 24,
        price=price,
        billing=tariffs.mode(r),
        rate=rate,
        billableDays=tariffs.days(end - start) if tariffs.mode(r) == "vehicle_day" else None,
        source=r.get("source", ""),
        **info,
    )


def approved_quote(s, o, p, parts):
    """Quote the approved parallel shipments, using the same cents as the cost ledger."""
    from telemetry import ledger

    plan = s.get("plan")
    if p.get("legs") or not plan or plan["id"] != p.get("planId"):
        raise ValueError("请核对已批准的调度方案，不能同时指定其他路线")
    if (
        not parts
        or o.get("issues")
        or sum(x["q"] for x in parts) != o["q"]
        or any(x.get("waiting") for x in parts)
    ):
        raise ValueError("当前安排不完整或存在履约风险，请先重新规划")
    services = {r["id"]: r for r in s["resources"]}
    fees = ledger(plan, services, o["id"])
    detail = []
    batch = 0
    for n, part in enumerate(plan["parts"]):
        if part["order"] != o["id"]:
            continue
        batch += 1
        for j, (rid, (a, b)) in enumerate(zip(part["legs"], part["times"])):
            r = services[rid]
            if r["pending"] or r.get("closed") or b - a != round(r["t"] * 24) or a < o.get("readyAt", 0):
                raise ValueError("运输条件已变化，请先复核并重新规划")
            detail.append(
                quote_segment(r, a, b, plan["rates"][rid], fees[n, j] / 100, batch=batch, q=part["q"])
            )
    return plan["costs"][o["id"]], max(x["day"] for x in detail), detail


def apply(s, action, p):
    key = p.get("id")
    if action == "receipt":
        c = get(s["clients"], key)
        value = amount(p.get("value"))
        if not c or not value or value > round(c.get("due", 0) - c.get("paid", 0), 2):
            raise ValueError("回款金额不能超过应收余额")
        c["paid"] = round(c.get("paid", 0) + value, 2)
        s.setdefault("receipts", []).insert(
            0, dict(client=key, hour=s["hour"], value=value, note=str(p.get("note", ""))[:200])
        )
        return f"{c['name']} 回款 ¥{value:,.2f}"
    o = get(s["orders"], key)
    if not o:
        raise ValueError("找不到相关订单")
    if action == "paper":
        name = p.get("name")
        status = p.get("status")
        if name not in (
            "装箱单",
            "商业发票",
            "报关资料",
            "检疫证明",
            "保险凭证",
            "运输合同",
        ) or status not in ("待提交", "已提交", "已核验", "异常", "过期"):
            raise ValueError("单证类型或状态无效")
        docs = s.setdefault("documents", [])
        docs[:] = [x for x in docs if (x["order"], x["name"]) != (key, name)]
        docs.append(
            dict(order=key, name=name, status=status, note=str(p.get("note", ""))[:200], hour=s["hour"])
        )
        return f"{key} · {name}已更新为{status}"
    if action != "quote":
        raise ValueError("未知业务操作")
    if o.get("cancel") or o.get("status") == "cancelled":
        raise ValueError("订单已取消")
    existing = parts_by(s.get("plan"))[key]
    if any(started(x, s["hour"]) for x in existing):
        raise ValueError("此单已发运，请以批准的方案为准")
    fee, margin = amount(p.get("fee", 0)), amount(p.get("margin", 0))
    if "planId" in p:
        price, day, detail = approved_quote(s, o, p, existing)
        pending = []
    else:
        if o.get("lock") and not any(x["legs"] == p.get("legs") for x in existing):
            raise ValueError("订单已锁定，变更报价路线前请先解除锁定")
        services = [get(s["resources"], x) for x in p.get("legs", [])]
        if not services or any(not r for r in services):
            raise ValueError("请指定完整的运输服务")
        route = next((x for x in candidates(s, key) if x["legs"] == p["legs"]), None)
        if not route:
            raise ValueError("请选择从提货至交付的连续路线")
        if route["issues"]:
            raise ValueError("不能报价，" + "、".join(route["issues"]))
        price, day = route["p"], route["t"]
        pending = [r["name"] for r in services if r["pending"]]
        detail = [
            quote_segment(r, start, end, r["p"], tariffs.charge(r, o["q"], end - start))
            for r, (start, end) in zip(services, route["times"])
        ]
    total = round(price + fee + margin, 2)
    reply = f"{o['name']}您好，{o['q']} 箱{o['goods']}从{o['a']}至{o['b']}，" + (
        "全程冷藏，" if o["cold"] else ""
    )
    when = f"预计 {day:g} 天" if not s["hour"] else f"预计在提货基准日后第 {day:.2f} 天到达"
    if p.get("planId") and len(existing) > 1:
        reply += f"分 {len(existing)} 批发运，"
        for batch, part in enumerate(existing, 1):
            segments = [d for d in detail if d["batch"] == batch]
            reply += (
                f"第 {batch} 批 {part['q']} 箱，" + "转".join(d["mode"] for d in segments) + "运输。"
            )
    else:
        reply += "经" + "、".join(f"{d['mode']}（{d['name']}）" for d in detail) + "，"
    reply += f"{when}，含服务费的整批报价为 ¥{total:,.2f}。"
    if pending:
        reply += "请先提供装箱单，" + "、".join(pending) + "的运力尚待确认，暂不能承诺到货日期。"
    else:
        reply += "报价以最终订舱及运力确认为准。"
    prior = next((q for q in s["quotes"] if q["order"] == key and not q["pending"]), None)
    delta = None
    if prior and prior.get("q") == o["q"] and prior.get("b") == o["b"] and prior["day"] > o["t"]:
        delta = price - prior["price"]
        # The purchase cost difference is for dispatchers only, never for the customer.
    quote = dict(
        id="Q-" + uuid.uuid4().hex[:7],
        order=key,
        customer=o["name"],
        goods=o["goods"],
        **{field: o[field] for field in (*cargo_master.CARGO, "productId") if field in o},
        cold=o["cold"],
        a=o["a"],
        hour=s["hour"],
        legs=detail,
        day=day,
        price=price,
        fee=fee,
        q=o["q"],
        t=o["t"],
        b=o["b"],
        delta=delta,
        margin=margin,
        total=total,
        pending=pending,
        reply=reply,
    )
    if p.get("planId"):
        quote["planId"] = p["planId"]
    s.setdefault("quotes", []).insert(0, quote)
    return f"{key} 生成报价草案 ¥{total:,.2f}"


def decode_import(text):
    """Use explicit structured fields only. Source messages never decide a shipment field."""
    if not isinstance(text, str):
        raise ValueError("请提供 UTF-8 编码的 CSV 或 JSON 文本")
    text = text.lstrip("\ufeff \n\r\t")
    if text.startswith("{"):
        try:
            obj = json.loads(text, parse_constant=lambda x: None)
        except json.JSONDecodeError as exc:
            raise ValueError(f"JSON 第 {exc.lineno} 行格式不正确") from None
        for key in ("orders", "resources", "clients", "products", "carriers"):
            records = obj.get(key, [])
            if not isinstance(records, list) or any(not isinstance(x, dict) for x in records):
                raise ValueError(f"JSON 的 {key} 必须是记录数组")
        if not isinstance(obj.get("locations", {}), dict):
            raise ValueError("JSON 的 locations 必须按节点名提供经纬度")
        if "snapshotExport" in obj and type(obj["snapshotExport"]) is not bool:
            raise ValueError("JSON 的 snapshotExport 须为布尔值")
        for service in obj.get("resources", []):
            # Older exports do not always have a confirmation flag.
            if service.get("pending") is None:
                service["pending"] = True
            if type(service["pending"]) is not bool:
                raise ValueError("JSON 中的 pending 须为布尔值，未核实运力请填 true")
        result = {
            k: obj[k]
            for k in ("orders", "clients", "resources", "locations", "products", "carriers")
            if k in obj
        }
        if obj.get("sampleData") is True:
            result["sampleData"] = True
        if obj.get("snapshotExport") is True:
            result["snapshotExport"] = True
            if "companyManual" in obj:
                result["companyManual"] = obj["companyManual"]
        return result

    try:
        rows = [r for r in csv.reader(io.StringIO(text, newline=""), strict=True) if r]
    except csv.Error as exc:
        raise ValueError("CSV 格式错误，请检查引号与列分隔符") from exc
    if len(rows) < 2:
        raise ValueError("请导入包含客户询价与运输报价的 CSV 或 JSON 文件")
    legacy = _legacy_rows()
    template = _template_rows(legacy)
    sample = (
        rows == legacy or rows == template or rows == _cargo_rows(template) or rows == _vehicle_rows()
    )
    if rows == legacy:
        # The last two rows describe later events, not accepted bookings.
        rows = template
    header = [x.strip() for x in rows[0]]
    if len(header) == 10:
        raise ValueError("旧版十列数据缺少货品、运输方式、舱位状态。请按新模板补齐三列后再导入。")
    if "模拟业务消息" in header:
        header[header.index("模拟业务消息")] = "业务消息"
    columns = (
        _VEHICLE_COLUMNS
        if len(header) == 21
        else (_COLUMNS + _CARGO_COLUMNS if len(header) == 19 else _COLUMNS)
    )
    if len(header) != len(columns) or set(header) != set(columns):
        raise ValueError("CSV 表头不匹配，请保留模板的 13 列、含货品规格的 19 列或含计费方式的 21 列。")
    indexes = [header.index(key) for key in columns]
    orders = []
    resources = []
    for i, record in enumerate(rows[1:], 1):
        where = f"CSV 第 {i + 1} 行"
        if len(record) != len(columns):
            raise ValueError(where + f"须有 {len(columns)} 列，空值也需保留分隔符")
        r = [record[j].strip() for j in indexes]
        if not r[1] or not r[3] or not r[4] or r[3] == r[4]:
            raise ValueError(where + "请填写消息来源及不同的起点、终点")
        # Physical vehicle offers carry no box quota. Keep validating shipment
        # quantities and the old box-only contract format.
        measured = r[0] == "运输报价" and len(columns) >= 19 and any(r[16:18])
        q = None if measured else _csv_number(r[8], where, "箱数", 1)
        if r[0] == "客户询价":
            if not r[10]:
                raise ValueError(where + "须明确填写货品")
            cold = _csv_choice(r[7], where, "运输要求", {"全程冷藏": True, "常温": False})
            orders.append(
                dict(
                    id=f"I{i}",
                    a=r[3],
                    b=r[4],
                    t=_csv_number(r[9], where, "最迟送达天数", 1),
                    q=q,
                    name=r[1],
                    goods=r[10],
                    cold=cold,
                    split=False,
                    merge=False,
                    source=r[2],
                )
            )
        elif r[0] == "运输报价":
            mode = _csv_choice(r[11], where, "运输方式", _MODES)
            cold = _csv_choice(
                r[7], where, "运输承诺", {"提供冷藏": True, "常温": False, "不提供冷藏": False}
            )
            pending = _csv_choice(
                r[12] or "待确认", where, "舱位状态", {"已确认": False, "待确认": True, "未确认": True}
            )
            resources.append(
                dict(
                    id=f"IS{i}",
                    a=r[3],
                    b=r[4],
                    name=r[1],
                    source=r[2],
                    **({} if measured else {"q": q, "used": 0}),
                    t=_csv_duration(r[5], where)
                    if len(columns) == 21
                    else _csv_number(r[5], where, "预计用时"),
                    p=_csv_number(
                        r[6], where, "计费单价" if len(columns) == 21 else "本段整批运费", high=10000000
                    ),
                    cold=cold,
                    mode=mode,
                    pending=pending,
                    type="临时采购",
                    exact=not measured,
                    share=False,
                    unit=False,
                )
            )
        else:
            raise ValueError(where + "的消息类型须为客户询价或运输报价，请单独登记后续变更")
        if len(columns) == 21:
            if r[0] == "客户询价":
                if any(r[19:]):
                    raise ValueError(where + "的计费方式和车辆数只能填在报价行")
            else:
                billing = _csv_choice(r[19], where, "计费方式", {v: k for k, v in tariffs.MODES.items()})
                resource = resources[-1]
                resource.update(billing=billing, unit=billing == "box", exact=not measured and billing == "batch")
                if billing == "vehicle_day":
                    if mode != "公路" or not resource["p"] or round(resource["t"] * 24) < 1:
                        raise ValueError(where + "整车按天须填写公路班次、正数日价和占车时间")
                    resource["vehicleCount"] = _csv_number(r[20] or "1", where, "车辆数", 1, 1200)
                elif r[20]:
                    raise ValueError(where + "仅整车按天可填写车辆数")
        if len(columns) >= 19:
            demand = r[0] == "客户询价"
            if any(r[16:19] if demand else r[13:16]):
                raise ValueError(where + "的货品规格和运力上限应分别填写在对应行")
            target = orders[-1] if demand else resources[-1]
            values = r[13:16] if demand else r[16:19]
            try:
                for key, v in zip(cargo_master.CARGO if demand else cargo_master.CAPACITY, values):
                    if v:
                        target[key] = cargo_master.validate(
                            key, v.split("|") if key in ("conditions", "capabilities") else v
                        )
            except ValueError as exc:
                raise ValueError(where + " " + str(exc)) from None
    if not orders or not resources:
        raise ValueError("CSV 至少需要一条客户询价和一条运输报价")
    return dict(orders=orders, resources=resources, sampleData=sample)


_COLUMNS = [
    "消息类型",
    "消息来源",
    "业务消息",
    "起点",
    "终点",
    "预计用时（天）",
    "本段整批运费（人民币元）",
    "运输要求或承诺",
    "箱数",
    "最迟送达天数",
    "货品",
    "运输方式",
    "舱位状态",
]
_MODES = {mode: mode for mode in ("公路", "铁路", "航空", "海运", "装卸", "仓储", "等待")}


def _legacy_rows():
    """Build the download template from the same in-memory B02 assumptions."""
    from simulation import official

    case = official()
    o = case["orders"][0]
    rows = [
        [*_COLUMNS[:2], "模拟业务消息", *_COLUMNS[3:10]],
        ["客户询价", o["name"], o["source"], o["a"], o["b"], "", "", "全程冷藏", str(o["q"]), str(o["t"])],
    ]
    for r in case["resources"]:
        rows.append([
            "运输报价", r["name"], r["source"], r["a"], r["b"], str(r["t"]), str(r["p"]),
            "提供冷藏", str(r["q"]), "",
        ])
    for label, sender, text in zip(
        ["车次确认", "客户改期"], ["单证同事", "客户"], case["officialMessages"][-2:], strict=True
    ):
        rows.append([label, sender, text] + [""] * 7)
    return rows


def _template_rows(legacy):
    """Explicit adapter for the fixed first inquiry and five quotes in the bundled file."""
    attributes = [
        ["鲜切花", "", ""],
        ["", "公路", "已确认"],
        ["", "铁路", "待确认"],
        ["", "公路", "已确认"],
        ["", "公路", "已确认"],
        ["", "装卸", "已确认"],
    ]
    return [_COLUMNS, *[row + fields for row, fields in zip(legacy[1:7], attributes, strict=True)]]


_CARGO_COLUMNS = [
    "每箱重量(kg)",
    "每箱体积(m³)",
    "特殊发运条件",
    "最大载重(kg)",
    "最大容积(m³)",
    "支持条件",
]


def _cargo_rows(base):
    return [
        base[0] + _CARGO_COLUMNS,
        base[1] + ["8.5", "0.06", "防震|禁止倒置", "", "", ""],
        *[r[:8] + [""] + r[9:] + ["", "", "", "1000", "6", "防震|禁止倒置"] for r in base[2:]],
    ]


_VEHICLE_COLUMNS = [*_COLUMNS[:6], "计费单价(元)", *_COLUMNS[7:], *_CARGO_COLUMNS, "计费方式", "车辆数"]


def _vehicle_rows():
    return [
        _VEHICLE_COLUMNS,
        [
            "客户询价",
            "瑞云器材",
            "45箱设备，需全程防震",
            "昆明",
            "广州",
            "",
            "",
            "常温",
            "45",
            "4",
            "设备",
            "",
            "",
            "100",
            "0.4",
            "防震",
            "",
            "",
            "",
            "",
            "",
        ],
        [
            "运输报价",
            "云岭公路运输",
            "可提供两辆车，每车每天1800元",
            "昆明",
            "广州",
            "1.5",
            "1800",
            "常温",
            "",
            "",
            "",
            "公路",
            "已确认",
            "",
            "",
            "",
            "5000",
            "25",
            "防震",
            "整车按天",
            "2",
        ],
        [
            "运输报价",
            "广南公路运输",
            "整批4000元",
            "昆明",
            "广州",
            "1",
            "4000",
            "常温",
            "",
            "",
            "",
            "公路",
            "已确认",
            "",
            "",
            "",
            "6000",
            "25",
            "防震",
            "按批",
            "",
        ],
    ]


def _csv_duration(text, where):
    try:
        duration = Decimal(text)
        if (
            duration.is_finite()
            and 0 <= duration <= 100000
            and abs(duration * 24 - round(duration * 24)) <= Decimal("0.0001")
        ):
            return float(duration)
    except (ValueError, InvalidOperation):
        pass
    raise ValueError(where + "的预计用时须为可换算为整小时的天数")


def csv_template(cargo=False, vehicles=False):
    """UTF-8 BOM for Excel. Contents are directly re-importable."""
    buf = io.StringIO(newline="")
    rows = _template_rows(_legacy_rows())
    csv.writer(buf, quoting=csv.QUOTE_ALL).writerows(
        _vehicle_rows() if vehicles else _cargo_rows(rows) if cargo else rows
    )
    return buf.getvalue().encode("utf-8-sig")


def _csv_choice(value, where, label, options):
    if value not in options:
        raise ValueError(where + "的" + label + "须为" + "、".join(options))
    return options[value]


def _csv_number(value, where, label, low=0, high=100000):
    if not value.isdecimal() or len(value) > 12 or not low <= int(value) <= high:
        raise ValueError(f"{where}的{label}须为 {low} 到 {high} 之间的整数")
    return int(value)
