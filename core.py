"""Transactional business operations. Only an explicit decision commits new allocations."""

import math
import re
from copy import deepcopy
from datetime import datetime
from uuid import uuid4

import business
import business_profiles
import cargo_master
from cargo_limits import physical
import tariffs
import tracking
import simulation as sim
from scheduling import NO_CAPACITY, by_id, candidates as candidates, make_plan, parts_by, preview, started, track
from storage import transaction


def uid(prefix):
    return prefix + "-" + uuid4().hex[:8]


def number(v, low=0, high=100000, integer=True):
    if (
        type(v) not in (int, float)
        or not math.isfinite(v)
        or not low <= v <= high
        or (integer and v != int(v))
    ):
        raise ValueError(f"请填写 {low} 到 {high} 之间的" + ("整数" if integer else "数字"))
    return int(v) if integer else v


def lookup(s, k, i):
    row = by_id(s[k]).get(i)
    if row is None:
        raise ValueError("未找到记录，请刷新后再试")
    return row


def view(raw):
    copied = deepcopy(raw)
    cargo_master.initialize(copied)
    for r in copied["resources"]:
        if r.get("maxKg") is None or r.get("maxM3") is None:
            r["needsSpecs"] = True
    s = track(sim.project(copied))
    tracking.project(s)
    for e in s["events"]:
        if (
            e["kind"]
            in ("温度超标", "制冷故障", "口岸关闭", "铁路中断", "机场停航", "班次取消", "道路封闭")
            or len(e["affected"]) >= 5
        ):
            e["severity"] = "高"
        elif e["affected"] or e["kind"] in ("设备故障", "缺件", "单证到期"):
            e["severity"] = "中"
        else:
            e["severity"] = "低"
    s.update(catalog=sim.CATALOG, scenarios=sim.SCENARIOS)
    s["profiles"] = business_profiles.project(s)
    return s


def log(s, action, text):
    entry = dict(
        id=uid("H"),
        rev=s["rev"],
        hour=s["hour"],
        action=action,
        text=text,
        at=datetime.now().astimezone().isoformat(timespec="seconds"),
    )
    s["history"].insert(0, entry)
    del s["history"][200:]
    return entry


def save(db, s, rev, action, text):
    s["rev"] = rev
    entry = log(s, action, text)
    projected = view(s)
    for raw, event in zip(s["events"], projected["events"]):
        if event["status"] == "active":
            raw.update(affected=event["affected"], resources=event["resources"])
            raw["impacted"] = sorted(set(raw.get("impacted", [])) | set(raw["affected"]))
            event["impacted"] = raw["impacted"]
    db.save(s, entry)
    return projected


def add_event(s, p):
    k, target = p.get("type"), p.get("target")
    spec = sim.TYPES.get(k)
    if not spec:
        raise ValueError("未知事件类型")
    scope = spec["scope"]
    allowed = {
        "order": by_id(s["orders"]),
        "resource": by_id(s["resources"]),
        "location": {x[j] for x in s["resources"] for j in ("a", "b")},
        "mode": {r["mode"] for r in s["resources"]},
    }[scope]
    if target not in allowed:
        raise ValueError("请选择有效的事件对象")
    field, nf = spec["fields"][:2]
    kind = p.get("kind") or field["default"]
    if kind not in field["options"]:
        raise ValueError("无效的事件子类")
    ratio = kind in ("抢舱", "冷库容量不足") and scope == "resource"
    if (ratio or kind == "舱位缩减") and not all(allowed[target].get(x) for x in ("maxKg","maxM3")):
        raise ValueError("请先补齐班次的最大载重和最大容积")
    value = number(p.get("value", nf["default"]), nf["min"], 100 if ratio else nf["max"])
    start = number(p.get("at") if p.get("at") is not None else s["hour"], s["hour"], 100000, False)
    duration = number(p.get("duration", spec["duration"]), 0, 100000, False)
    dest = str(p.get("destination", "")).strip()
    if scope == "order":
        o = lookup(view(s), "orders", target)
        if o["phase"] == "delivered" or o.get("cancel"):
            raise ValueError("已送达或取消的订单不能变更")
        if kind == "改址" and (
            not dest or dest == o["a"] or dest not in {r["b"] for r in s["resources"]}
        ):
            raise ValueError("请选择已有可收货节点")
        if kind == "减量" and value >= o["q"]:
            raise ValueError("减量须小于订单箱数")
        if kind in ("增量", "减量") and o["phase"] == "transit":
            raise ValueError("已在途货量不可变更")
    if kind == "紧急插单" and len(s["orders"]) >= 300:
        raise ValueError("订单达到 300 笔上限")
    e = dict(
        id=uid("E"),
        type=k,
        target=target,
        name=spec["name"],
        kind=kind,
        value=value,
        at=start,
        duration=duration,
        end=start + duration if duration else None,
        status="scheduled",
        affected=[],
        resources=[],
        note=str(p.get("note", ""))[:500],
        destination=dest,
    )
    if kind == "紧急插单":
        for unit in ("kgPerBox", "m3PerBox"):
            e[unit] = cargo_master.measure(unit, p.get(unit))
            if not e[unit]:
                raise ValueError("请填写插单货品的每箱重量和每箱体积")
        e["rushId"] = uid("RUSH")
    s["events"].insert(0, e)
    if start <= s["hour"]:
        activate(s, e)
    else:
        planned = deepcopy(s)
        planned["events"][0]["status"] = "active"
        planned["hour"] = start
        impact = sim.project(planned)["events"][0]
        e.update(affected=impact["affected"], resources=impact["resources"])
    return e


def activate(s, e):
    e["status"] = "active"
    if e.get("rushId"):
        r = lookup(s, "resources", e["target"])
        name = "加急委托 " + e["rushId"][-5:]
        s["clients"].append(dict(sim.client(name, uid("C"), r["b"]), level="A"))
        s["orders"].append(
            dict(
                id=e["rushId"],
                name=name,
                goods="加急物资",
                kgPerBox=e.get("kgPerBox"),
                m3PerBox=e.get("m3PerBox"),
                a=r["a"],
                b=r["b"],
                q=e["value"],
                t=math.ceil(max(s["hour"] / 24, r.get("depart") or 0) + r["t"] + 1),
                cold=r["cold"],
                split=False,
                merge=False,
                source="模拟竞争插单 " + e["id"],
            )
        )
        business.seed(s)


def resolve(s, e):
    if e["status"] not in ("active", "scheduled"):
        raise ValueError("事件已结束")
    if e["status"] == "active" and e.get("rushId"):
        oid = e["rushId"]
        if not any(started(p, s["hour"]) for p in parts_by(s["plan"])[oid]):
            lookup(s, "orders", oid)["cancel"] = True
            remove_allocation(s, oid)
    e["status"] = "cancelled" if e["status"] == "scheduled" else "resolved"
    e["resolvedAt"] = s["hour"]


def move(s, end):
    """Commit only elapsed movement. Never board a missed or suspended departure."""
    h = s["hour"]
    if not s["plan"] or end <= h:
        return []
    live = view(s)
    rs = by_id(live["resources"])
    orders = by_id(live["orders"])
    amended = []
    disrupted = set()
    # Release all unstarted portions together when the first mismatched dispatch
    # is due. Removing just one could make the remaining quantity look correct.
    invalid = {
        p["order"]
        for p in live["plan"]["parts"]
        if not p.get("tracking") and orders[p["order"]]["allocationIssues"] and h <= p["times"][0][0] < end
    }
    for p in live["plan"]["parts"]:
        if p.get("waiting") or p.get("tracking"):
            amended.append(p)
            continue
        oid = p["order"]
        o = orders[oid]
        if oid in invalid and not started(p, h):
            disrupted.add(oid)
            continue
        last = 0
        for j, (rid, (a, b)) in enumerate(zip(p["legs"], p["times"])):
            r = rs[rid]
            if b <= h and a < h:
                last = b
                continue
            if a >= h:
                blocked = (
                    r.get("closed")
                    or o["allocationIssues"]
                    or r.get("cargoIssues")
                    or r["pending"]
                    or (not physical(r) and r["load"] + r["used"] > r["q"])
                    or o["cold"]
                    and not r["cold"]
                    or o.get("cancel")
                    or o.get("hold")
                    or (not j and o.get("readyAt", 0) > a)
                    or (r.get("depart") is not None and a < last)
                )
                if blocked and a < end:
                    disrupted.add(oid)
                    p.update(legs=p["legs"][:j], times=p["times"][:j], waiting=True)
                    break
                if r.get("depart") is None and last > a:
                    b += last - a
                    a = last
            if a < end:
                b = max(b, a + round(r["t"] * 24))
            if p["times"][j] != [a, b]:
                disrupted.add(oid)
                p["times"][j] = [a, b]
            last = b
        if p["legs"]:
            if o["allocationIssues"] and p["times"][-1][1] <= end:
                # An already departed last leg can arrive at the original node,
                # but cannot deliver a consignment whose destination changed.
                p["waiting"] = True
                disrupted.add(oid)
            p["day"] = p["times"][-1][1] / 24
            amended.append(p)
    if not disrupted:
        return []
    # Preserve rates on the sections already purchased and immutable history in revisions.
    s["plan"] = make_plan(live, amended, "execution", False, s["plan"].get("blocked", []))
    return ["更新实际交接 " + ",".join(sorted(disrupted))]


def advance(s, amount):
    end = round(s["hour"] + amount, 6)
    transitions = []
    for e in s["events"]:
        if e["status"] == "scheduled" and e["at"] <= end:
            transitions.append((e["at"], 1, e))
        if e["status"] in ("scheduled", "active") and e["end"] is not None and e["end"] <= end:
            transitions.append((e["end"], 0, e))
    notes = []
    for at, opening, e in sorted(transitions, key=lambda x: x[:2]):
        notes.extend(move(s, at))
        s["hour"] = at
        if opening:
            activate(s, e)
            impact = lookup(view(s), "events", e["id"])
            e.update(affected=impact["affected"], resources=impact["resources"])
        else:
            resolve(s, e)
        notes.append(e["kind"] + ("生效" if opening else "结束"))
    notes.extend(move(s, end))
    s["hour"] = end
    if s["proposal"]:
        s["proposal"]["stale"] = True
    return notes


def fresh(name, params=None):
    p = params or {}
    if name == "generated":
        s = sim.generate(
            number(p.get("seed", 20261229), 1, 999999999),
            number(p.get("count", 60), 1, 200),
            number(p.get("priceFactor", 1), 0.1, 4, False),
            number(p.get("capacityFactor", 1), 0.1, 4, False),
        )
    else:
        s = sim.seed(name)
    if name == "generated":
        cargo_master.generated_dimensions(s)
    cargo_master.initialize(s)
    if name in ("world", "generated"):
        s["plan"] = preview(view(s), {})
        s["plan"]["approvedAt"] = 0
    business.seed(s)
    if name == "world":
        s["hour"] = 12
        add_event(
            s,
            dict(
                type="capacity",
                target="W004",
                kind="舱位缩减",
                value=40,
                duration=72,
                note="铁路方调整整柜配额，兰州至霍尔果斯可用上限降至 1,080 kg、8.64 m³。",
            ),
        )
        add_event(
            s,
            dict(
                type="weather",
                target="新加坡港",
                kind="台风",
                value=12,
                duration=144,
                note="新加坡港到发班次预计各延误 12 小时。",
            ),
        )
        add_event(
            s, dict(type="customs", target="满洲里口岸", kind="查验", value=18, at=36, duration=72)
        )
    return s


def init():
    with transaction(write=True, init=True) as db:
        if not db.active(True):
            save(db, fresh("world"), 1, "init", "载入全球联运，初始调度已批准")
        else:
            db.migrate_catalog()


def state():
    with transaction() as db:
        name, rev = db.active()
        return view(dict(db.load(name), rev=rev))


def replay(rev):
    with transaction() as db:
        s = view(db.replay(rev))
        s["replay"] = True
        return s


def sandbox_event(s, payload):
    with transaction() as db:
        name, rev = db.active()
        if s["rev"] != rev or s["scenario"] != name:
            raise ValueError("场景已变化，请刷新后重试")
        raw = dict(db.load(name), rev=rev, hour=s["hour"])
    operate(raw, "event", dict(payload, solve=True))
    return view(raw)


def tick():
    with transaction() as db:
        if not db.sql(
            "SELECT w.speed FROM workspace w JOIN active_workspace a ON w.scenario=a.scenario"
        ).fetchone()[0]:
            return
    with transaction(write=True) as db:
        name, rev = db.active(True)
        s = dict(db.load(name), rev=rev)
        if not s["speed"]:
            return
        # Do not jump over a scheduled incident even at high simulation speed.
        next_times = [e["at"] for e in s["events"] if e["status"] == "scheduled"]
        next_times.extend(
            e["end"] for e in s["events"] if e["status"] == "active" and e["end"] is not None
        )
        target = min(next_times + [s["hour"] + s["speed"]])
        triggered = target in next_times
        notes = advance(s, target - s["hour"])
        if triggered:
            s["speed"] = 0
            try:
                notes.append(operate(s, "solve", {}))
            except ValueError as exc:
                notes.append("自动重排未完成，" + str(exc))
        if notes:
            save(db, s, rev + 1, "tick", "、".join(notes))
        elif s["proposal"] and s["proposal"].get("stale"):
            db.save(dict(s, rev=rev))
        else:
            db.sql("UPDATE workspace SET sim_hour=? WHERE scenario=?", (s["hour"], name))


def remove_allocation(s, oid):
    if not s["plan"]:
        return
    parts = [p for p in s["plan"]["parts"] if p["order"] != oid]
    s["plan"] = make_plan(view(s), parts, "manual", False, []) if parts else None


FIELDS = {
    "order": "name goods q a b t cold split merge receiver source preference",
    "resource": "name q a b t cold p mode billing unit pending share exact depart type source used",
    "client": "name addr num amount due paid date limit level",
    "product": "name",
    "carrier": "name",
}


def upsert(s, k, p, importing=False, *, restore_snapshot=False):
    table = k + "s"
    rid = p.get("id") or uid(k[0].upper())
    if not isinstance(rid, str) or not re.fullmatch(r"[\w.:-]{1,96}", rid):
        raise ValueError("编号格式有误")
    existing = by_id(s[table]).get(rid)
    if importing and existing:
        raise ValueError("导入编号重复")
    if (
        not existing
        and len(s[table])
        >= {"orders": 300, "resources": 1200, "clients": 5000, "products": 5000, "carriers": 2000}[table]
    ):
        raise ValueError("数量超过场景上限")
    if k in cargo_master.PROFILES:
        return cargo_master.profile(s, k, p, rid, existing)
    if k == "order":
        row = dict(id=rid, cold=False, split=False, merge=False, goods="货物")
    elif k == "resource":
        row = dict(
            id=rid,
            cold=False,
            pending=True,
            exact=False,
            unit=False,
            share=False,
            used=0,
            type="临时采购",
            mode="公路",
        )
    else:
        row = sim.client("", rid)
    if existing:
        row.update(existing)
    for key in FIELDS[k].split():
        if key not in p:
            continue
        if k == "resource" and key in ("q", "used", "exact"):
            # Decide after the service has inherited the carrier's physical limits.
            continue
        v = p[key]
        if key in ("cold", "split", "merge", "unit", "pending", "share", "exact"):
            if type(v) is not bool:
                raise ValueError("请选择有效的业务选项")
        elif k == "resource" and key == "t":
            v = number(v, 0, 100000, False)
            if abs(v * 24 - round(v * 24)) > 0.0001:
                raise ValueError("运输时间须能换算为整小时")
        elif key in ("q", "used", "t", "num", "p", "depart", "due", "paid", "limit", "amount"):
            if key == "depart" and v in (None, ""):
                v = None
            else:
                v = number(
                    v,
                    1 if key == "q" or (key == "t" and k == "order") else 0,
                    10000000
                    if key == "p"
                    else 1000000000
                    if key in ("due", "paid", "limit", "amount")
                    else 100000,
                    key not in ("due", "paid", "limit", "amount"),
                )
        else:
            if not isinstance(v, str) or len(v) > 4000:
                raise ValueError("名称或原始资料无效")
            v = v.strip()
        row[key] = v
    if k == "order" and row.get("preference") and row["preference"] not in business_profiles.GOALS:
        raise ValueError("本单客户偏好请选择费用优先、时效优先或减少改线")
    cargo_master.snapshot(s, k, p, row, existing, importing, restore_snapshot=restore_snapshot)
    if k == "order" and existing and row["name"] != existing["name"] and "preference" not in p:
        row.pop("preference", None)
    if k == "resource":
        if not importing and (not row.get("maxKg") or not row.get("maxM3")):
            raise ValueError("请填写运力的最大载重和最大容积")
        if physical(row):
            row.pop("q", None)
            row.update(used=0, exact=False)
        else:
            # Only old contracts with neither physical limit have box quotas.
            if "q" in p and p["q"] not in (None, ""):
                row["q"] = number(p["q"], 0 if importing else 1, 100000)
            if "used" in p:
                row["used"] = number(p["used"])
            if "exact" in p:
                if type(p["exact"]) is not bool:
                    raise ValueError("请选择有效的业务选项")
                row["exact"] = p["exact"]
            if "q" not in row:
                raise ValueError("请填写运力的最大载重和最大容积")
        tariffs.bind_rate(row, p, existing, s["carriers"])
    if not row.get("name"):
        raise ValueError("请填写名称")
    if k == "client":
        if (
            existing
            and row["paid"] != existing.get("paid", 0)
            and any(r["client"] == rid for r in s["receipts"])
        ):
            raise ValueError("已有回款流水，请通过回款登记更新已收金额")
        if row["level"] not in ("自动", "A", "B", "N", "C") or row["paid"] > row["due"]:
            raise ValueError("客户等级或账款有误")
        if any(c["name"] == row["name"] and c["id"] != rid for c in s["clients"]):
            raise ValueError("客户名称重复")
        if existing:
            for o in s["orders"]:
                if o["name"] == existing["name"]:
                    o["name"] = row["name"]
    else:
        if (
            not all(row.get(j) for j in ("a", "b"))
            or (k == "order" and "q" not in row)
            or row["a"] == row["b"]
            or "t" not in row
        ):
            raise ValueError("请核对订单起终点、箱数和天数" if k == "order" else "请核对运输服务起终点和运输用时")
        if k == "order":
            if importing and p.get("cancel"):
                row["cancel"] = True
            if existing and (
                row.get("lock") or any(started(x, s["hour"]) for x in parts_by(s["plan"])[rid])
            ):
                raise ValueError("已发运或手动锁定的订单不可直接编辑")
            if existing and any(
                existing.get(f) != row.get(f)
                for f in (
                    "q",
                    "a",
                    "b",
                    "name",
                    "goods",
                    "receiver",
                    "cold",
                    "productId",
                    *cargo_master.CARGO,
                )
            ):
                for d in s["documents"]:
                    if d["order"] == rid and d["status"] in ("已提交", "已核验"):
                        d.update(status="待提交", note="委托内容已变化，请重新核对单证", hour=s["hour"])
            if row["name"] not in {c["name"] for c in s["clients"]}:
                s["clients"].append(sim.client(row["name"], uid("C"), row["b"]))
        else:
            if importing and (p.get("closed") or (not physical(row) and not row["q"])):
                row["pending"] = True
            if (
                row["mode"] not in ("公路", "铁路", "航空", "海运", "装卸", "仓储", "等待")
                or "p" not in row
            ):
                raise ValueError("运输方式或运费无效")
            if not physical(row) and (row["used"] > row["q"] or row["exact"] and row["share"]):
                raise ValueError("请核对容量与限定报价量")
            if existing and any(rid in x["legs"] for x in (s["plan"] or {}).get("parts", [])):
                if tariffs.mode(row) != tariffs.mode(existing) or any(
                    row.get(j) != existing.get(j) for j in ("a", "b", "depart", "mode", "unit", "t")
                ):
                    raise ValueError(
                        "已安排的服务不可直接改变线路或班次，请登记运输异常或先调整调度方案"
                    )
    if existing:
        existing.clear()
        existing.update(row)
    else:
        s[table].append(row)
    return rid


def save_vehicles(s, p, *, importing=False, restore_snapshot=False):
    """Create distinct capacity per physical truck. Existing services remain individually editable."""
    count = number(p.get("vehicleCount", 1), 1, 1200)
    if count > 1:
        if p.get("id") in by_id(s["resources"]):
            raise ValueError("仅新增整车班次时可批量登记车辆")
        if len(s["resources"]) + count > 1200:
            raise ValueError("车辆数超过剩余运力登记上限")
    rid = upsert(s, "resource", p, importing, restore_snapshot=restore_snapshot)
    if count > 1:
        first = lookup(s, "resources", rid)
        if tariffs.mode(first) != "vehicle_day":
            raise ValueError("只有整车按天计费可批量登记车辆")
        for _ in range(count - 1):
            s["resources"].append(dict(deepcopy(first), id=uid("R")))
    return rid, count


def imported(p):
    s = sim.seed("custom")
    s["sampleData"] = p.get("sampleData") is True
    restore = p.get("snapshotExport") is True
    kinds = ("client", "product", "carrier", "order", "resource")
    if restore:
        if not any(p.get(k + "s") for k in kinds):
            raise ValueError("导出资料为空，已保留原工作区")
        if "companyManual" in p:
            s["companyManual"] = business_profiles.validate("company", p["companyManual"])
        # The export already carries its own catalog, including intentionally unbound rows.
        s["catalogVersion"] = 1
    elif not p.get("orders") or not p.get("resources"):
        raise ValueError("需提供订单及运输资源")
    s.update(products=[], carriers=[])
    for k in kinds:
        for row in p.get(k + "s", []):
            if not restore and k == "order" and "products" not in p:
                row = {key: v for key, v in row.items() if key != "productId"}
            if not restore and k == "resource" and "carriers" not in p:
                row = {key: v for key, v in row.items() if key != "carrierId"}
            if k == "resource":
                save_vehicles(s, row, importing=True, restore_snapshot=restore)
            else:
                upsert(s, k, row, importing=True, restore_snapshot=restore)
                if restore and k in ("client", "carrier") and "profileManual" in row:
                    s[k + "s"][-1]["profileManual"] = business_profiles.validate(k, row["profileManual"])
    for node, point in p.get("locations", {}).items():
        s["locations"][node] = [number(point[0], -180, 180, False), number(point[1], -90, 90, False)]
    sim.locate(s)
    cargo_master.initialize(s)
    business.seed(s)
    return s


def no_capacity(state, oid, payload):
    """Classify a failed unconstrained dispatch, not a user filter or document hold."""
    order = lookup(state, "orders", oid)
    if order.get("hold") or order.get("lock") or order.get("cancel") or order.get("phase") == "delivered":
        return False
    if any(payload.get(k) for k in ("via", "avoid", "station", "manual", "overrides")):
        return False
    return True


def no_candidate_capacity(state, oid, paths):
    """Whole-order paths alone cannot rule out a split or an in-transit diversion."""
    order = lookup(state, "orders", oid)
    if order.get("phase") == "transit" or not no_capacity(state, oid, {}):
        return False
    if paths and (order.get("split") or len(paths) >= 500):
        return False
    return not any(not path["pending"] and not path["issues"] for path in paths)


def operate(s, action, p):
    if action == "profile":
        return business_profiles.save(s, p)
    if action == "tracking":
        return tracking.report(s, p)
    if action == "batchImport":
        from batch_import import append_confirmed

        return append_confirmed(s, p)
    key = p.get("id")
    if action == "clock":
        s["speed"] = number(p["speed"], 0, 168, False)
        return f"仿真速度调整为每秒 {s['speed']} 小时"
    if action == "advance":
        n = number(p["hours"], 0.001, 100000, False)
        return "、".join([f"推进 {n} 小时"] + advance(s, n))
    if action == "solve":
        if p.get("overrides"):
            raise ValueError("假设参数仅供试算，请先核对订单变更")
        if p.get("eventId") and lookup(s, "events", p["eventId"])["status"] != "active":
            raise ValueError("事件已结束，请重新试算")
        state = view(s)
        trial = preview(state, p)
        missing = set(trial["orderIds"]).intersection(trial["unassigned"])
        if p.get("requireComplete") and missing:
            if trial["optimal"] and any(no_capacity(state, oid, p) for oid in missing):
                raise ValueError(NO_CAPACITY)
            raise ValueError("未找到可完整履约的方案，已保留当前调度和原提案")
        s["proposal"] = trial
        s["speed"] = 0
        s["proposal"]["rev"] = s["rev"] + 1
        return f"生成调度草案 {s['proposal']['id']}，{len(s['proposal']['changed'])} 单变化"
    if action in ("approve", "reject"):
        x = s["proposal"]
        if not x or key != x["id"]:
            raise ValueError("草案已变更或不存在，请重新试算")
        if action == "approve":
            if (
                x.get("stale")
                or x["createdAt"] != s["hour"]
                or x["baseId"] != (s["plan"] or {}).get("id")
            ):
                raise ValueError("业务条件已变化，请重新试算")
            scope = x.get("orderIds", [])
            if len(scope) == 1 and scope[0] in x.get("unassigned", []):
                raise ValueError("本单未获得完整运力，不能用空方案替换现有安排。请补录运力或调整订单。")
            s["plan"] = dict(x, approvedAt=s["hour"])
        s["proposal"] = None
        return (
            ("批准" if action == "approve" else "驳回")
            + "调度草案 "
            + key
            + " "
            + str(p.get("reason", ""))[:200]
        )
    if action in ("quote", "receipt", "paper"):
        effective = view(s)
        text = business.apply(effective, action, p)
        for field in ("quotes", "receipts", "documents", "clients"):
            s[field] = effective[field]
        if action in ("receipt", "paper") and s["proposal"]:
            s["proposal"]["stale"] = True
        return text
    if s["proposal"]:
        s["proposal"]["stale"] = True
    if action == "drill":
        chain = p.get("events")
        if not isinstance(chain, list) or not 1 <= len(chain) <= 12:
            raise ValueError("每组演练支持 1 到 12 个事件")
        group = uid("RUN")
        for item in chain:
            delay = number(item.get("delay"), 1, 10000)
            ev = add_event(s, dict(item, at=s["hour"] + delay))
            ev["group"] = group
        return f"编排演练 {group}，计划 {len(chain)} 个事件"
    if action == "event":
        e = add_event(s, p)
        if p.get("solve") and e["status"] == "active":
            operate(s, "solve", dict(objective=p.get("objective", "cost")))
        return (
            "计划" if e["status"] == "scheduled" else "注入"
        ) + f"{e['kind']} · {e['target']} · {e['id']}"
    if action == "recover":
        e = lookup(s, "events", key)
        resolve(s, e)
        return "解除 " + e["kind"] + " · " + e["target"]
    if action in FIELDS:
        creating = action == "order" and key not in by_id(s["orders"])
        if action == "resource":
            rid, count = save_vehicles(s, p)
            if count > 1:
                sim.locate(s)
                return f"新增 {count} 辆整车班次，首车编号 {rid}"
        else:
            rid = upsert(s, action, p)
        if creating:
            s["documents"].extend(
                dict(order=rid, name=name, status="待提交", note="新建委托")
                for name in ("装箱单", "商业发票", "报关资料")
            )
        sim.locate(s)
        return "保存业务资料 " + rid
    if action == "delete":
        kind = p["kind"]
        if kind not in FIELDS:
            raise ValueError("类型错误")
        table = kind + "s"
        item = lookup(s, table, key)
        cargo_master.guard_delete(s, kind, key)
        if kind == "client" and any(o["name"] == item["name"] for o in s["orders"]):
            raise ValueError("客户尚有关联订单")
        if kind == "client" and any(x["client"] == key for x in s["receipts"]):
            raise ValueError("客户存在已登记回款")
        if kind == "order" and any(x["order"] == key for x in s["quotes"]):
            raise ValueError("订单存在报价记录")
        if any(
            (kind == "order" and key == x["order"]) or (kind == "resource" and key in x["legs"])
            for k in ["plan", "proposal"]
            for x in (s[k] or {}).get("parts", [])
        ):
            raise ValueError("存在调度记录，无法删除")
        if kind in ("order", "resource") and any(
            e["target"] == key and e["status"] in ("scheduled", "active") for e in s["events"]
        ):
            raise ValueError("存在关联事件，无法删除")
        s[table].remove(item)
        if kind == "order":
            s["documents"] = [x for x in s["documents"] if x["order"] != key]
        return "删除 " + key
    if action == "confirm":
        r = lookup(s, "resources", key)
        if not r["pending"]:
            raise ValueError("该资源已经确认")
        r["pending"] = False
        if p.get("sampleConfirmation") is True and key == "BR2" and s.get("officialMessages"):
            r["source"] += "\n" + s["officialMessages"][6]
            for d in s["documents"]:
                if d["order"] == "B01" and d["name"] == "装箱单":
                    d.update(status="已核验", note=s["officialMessages"][6], hour=s["hour"])
        return "确认运力 " + r["name"] + " · " + key
    if action in ("lock", "unlock", "cancel"):
        o = lookup(s, "orders", key)
        if action == "unlock":
            o.pop("lock", None)
            return "解除手动锁定 " + key
        if any(started(x, s["hour"]) for x in parts_by(s["plan"])[key]):
            raise ValueError("已发运，请使用在途重排")
        if action == "cancel":
            if o.get("lock"):
                raise ValueError("请先解除锁定")
            o["cancel"] = True
            remove_allocation(s, key)
            return "取消订单 " + key
        x = preview(view(s), dict(manual=[dict(order=key, legs=p["legs"])]))
        o["lock"] = True
        s["plan"] = dict(x, approvedAt=s["hour"])
        s["proposal"] = None
        return "手动锁定 " + key
    raise ValueError("未知操作")


def act(action, payload):
    with transaction(write=True) as db:
        name, rev = db.active(True)
        if payload.get("rev") is not None and rev != payload["rev"]:
            raise ValueError("版本冲突，请刷新后重试")
        if (
            payload.get("snapshotHour") is not None
            and payload["snapshotHour"]
            != db.sql("SELECT sim_hour FROM workspace WHERE scenario=?", (name,)).fetchone()[0]
        ):
            raise ValueError("运输进度已更新，请重新试算")
        if action in ("switch", "reset", "import", "generate"):
            target = {"import": "custom", "generate": "generated"}.get(
                action, payload.get("scenario", name)
            )
            if action == "import":
                s = imported(payload)
            elif action == "generate":
                s = fresh(target, payload)
            elif action == "reset":
                s = fresh(target, (db.load(target) or {}).get("generation"))
            else:
                s = db.load(target) or fresh(target)
            s["speed"] = 0
            text = (
                {
                    "switch": "切换场景",
                    "reset": "重置场景",
                    "import": "导入资料",
                    "generate": "生成业务仿真",
                }[action]
                + " · "
                + target
            )
        else:
            s = dict(db.load(name), rev=rev)
            text = apply_change(s, action, payload)
        return save(db, s, rev + 1, action, text)


def apply_change(s, action, payload):
    text = operate(s, action, payload)
    if (action == "solve" or action == "event" and payload.get("solve")) and payload.get(
        "maxAdditional"
    ) is not None:
        cap = number(payload["maxAdditional"], 0, 1000000000, False)
        a, b = s["plan"], s["proposal"]
        if (
            not a
            or not b
            or b.get("stale")
            or not set(a["costs"]) - set(a["unassigned"])
            or set(a["costs"]) - set(a["unassigned"]) != set(b["costs"]) - set(b["unassigned"])
        ):
            raise ValueError("重排前后履约范围不同，请重新核对预算")
        if b["total"] - a["total"] > cap:
            raise ValueError("所需追加运费超出预算，请重新试算")
        b["maxAdditional"] = cap
    return text
