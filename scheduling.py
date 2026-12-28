"""Hour-level adapter for the original all-or-nothing, lexicographic MILP."""

from collections import defaultdict
from copy import deepcopy
from datetime import date, timedelta
from math import ceil
from uuid import uuid4

import planner
import tariffs
from cargo_limits import (
    cargo_issues,
    cargo_totals,
    exact_lot,
    exclusive,
    external_occupancy,
    physical,
    reserve_cargo,
    shareable,
    sharing_group,
)


NO_CAPACITY = "无运力，无法进行规划。请维护运力后继续。"


def hours(n):
    return round(n * 24)


def by_id(rows):
    return {x["id"]: x for x in rows}


def parts_by(plan):
    result = defaultdict(list)
    for p in (plan or {}).get("parts", []):
        result[p["order"]].append(p)
    return result


def started(part, hour):
    # At H+0 simulated orders are still available to the dispatcher.
    if part.get("tracking"):
        return part["tracking"]["started"]
    return sum(a < hour for a, b in part["times"])


def handoff_eta(report, service):
    """Add only disruption time incurred since the last ETA was supplied."""
    if report["stage"] in ("arrived", "signed"):
        return report["at"]
    now = hours(service["t"])
    return report["eta"] + max(0, now - report.get("segmentHours", now))


def _timing_changed(r, slot):
    if tariffs.mode(r) != "vehicle_day" or r.get("depart") is None:
        return False
    begin, end = slot
    return begin != hours(r["depart"]) or end - begin != hours(r["t"])


def _cargo_manifest(s, excluded=None):
    """Sum the approved quantities on each service, optionally releasing one order."""
    orders = by_id(s["orders"])
    manifest = {r["id"]: dict(r, cargoIssues=[]) for r in s["resources"]}
    members = defaultdict(set)
    for part in (s.get("plan") or {}).get("parts", []):
        if part["order"] == excluded:
            continue
        order = orders[part["order"]]
        for j, rid in enumerate(part["legs"]):
            r = manifest[rid]
            if excluded and _timing_changed(r, part["times"][j]):
                r["cargoIssues"].append("班次时间变化，需整车重排")
            if excluded and part.get("tracking") and j < part["tracking"]["started"]:
                r["cargoIssues"].append("已启运，不可追加配载")
            r["cargoIssues"].extend(reserve_cargo(r, order, part["q"]))
            members[rid].add(order["id"])
    for rid, ids in members.items():
        if len(ids) > 1:
            r = manifest[rid]
            if any(exclusive(orders[oid]) for oid in ids):
                r["cargoIssues"].append("专车不可合运")
            elif any(not shareable(orders[oid], r) for oid in ids) or len(
                {sharing_group(orders[oid], r) for oid in ids}
            ) > 1:
                r["cargoIssues"].append("班次不能混装")
    return manifest


def track(s):
    """Derive current position, affected capacity and explanations from the approved schedule."""
    parts = parts_by(s["plan"])
    rs = by_id(s["resources"])
    for rid, load in _cargo_manifest(s).items():
        rs[rid].update(cargo_totals(load), cargoIssues=list(dict.fromkeys(load["cargoIssues"])))
    cs = {x["name"]: x for x in s["clients"]}
    h = s["hour"]
    # Sample ledgers share the original optimizer's reference date. Imported ledgers use their import day.
    start = s.get("referenceDate") or (
        date.today().isoformat() if s.get("scenario") == "custom" else "2026-12-29"
    )
    as_of = (date.fromisoformat(start) + timedelta(days=int(h // 24))).isoformat()
    for o in s["orders"]:
        c = cs[o["name"]]
        level = c.get("level", "自动")
        if level not in ("A", "B", "N", "C"):
            overdue = c.get("date") and c["date"] < as_of and c.get("paid", 0) < c.get("due", 0)
            level = (
                "C"
                if overdue
                else "A"
                if c.get("num", 0) >= 30 or c.get("amount", 0) >= 500000
                else "B"
                if c.get("num")
                else "N"
            )
        o["priority"] = "ABNC".index(level)
        o["level"] = level
        o.update(progress=0, current=None, location=o["a"], risk=0, allocationIssues=[])
        routes = parts[o["id"]]
        issues = []
        if o.get("hold"):
            issues.append(o["hold"])
        if o.get("cancel"):
            issues.append("已取消")
        status = "pending"
        if routes:
            status = "planned"
            if sum(p["q"] for p in routes) != o["q"]:
                o["allocationIssues"].append("数量变更")
            if any(rs[p["legs"][0]]["a"] != o["a"] for p in routes):
                o["allocationIssues"].append("提货节点变更")
            if any(not p.get("waiting") and rs[p["legs"][-1]]["b"] != o["b"] for p in routes):
                o["allocationIssues"].append("收货节点变更")
            issues.extend(o["allocationIssues"])
            if any(p.get("waiting") for p in routes):
                issues.append("待安排接续运输")
            first = min(p["times"][0][0] for p in routes)
            end = max(p["times"][-1][1] for p in routes)
            if first < h:
                status = "transit"
                o["progress"] = min(1, round((h - first) / max(1, end - first), 4))
            if end <= h and not o["allocationIssues"] and not any(p.get("waiting") for p in routes):
                status = "delivered"
                o["progress"] = 1
            for p in routes:
                eta = 0
                for ix, (rid, (a, b)) in enumerate(zip(p["legs"], p["times"])):
                    r = rs[rid]
                    if b <= h:
                        o["location"] = r["b"]
                        eta = b
                        continue
                    if a < h:
                        o["current"] = rid
                        o["location"] = r["a"]
                    if r.get("closed") or r["pending"]:
                        issues.append("服务停用或待确认")
                    if not physical(r) and r["load"] + r["used"] > r["q"]:
                        issues.append("舱位不足")
                    issues.extend(r["cargoIssues"])
                    if o["cold"] and not r["cold"]:
                        issues.append("冷链中断")
                    if r.get("depart") is not None and eta > a:
                        issues.append("错过班次")
                    eta = max(a, eta) + hours(r["t"])
                if eta > hours(o["t"]):
                    issues.append("预计超期")
                o["eta"] = max(o.get("eta", 0), eta)
            if first >= h and o.get("readyAt", 0) > first:
                issues.append("单证查验")
        elif h >= hours(o["t"]):
            issues.append("仍未发运，已到交期")
        o["phase"] = status
        o["issues"] = list(dict.fromkeys(issues))
        if status != "delivered" and (issues or o["affected"]):
            status = "risk"
            o["risk"] = min(100, 35 * len(o["affected"]) + 65 * len(o["issues"]))
        if o.get("cancel"):
            status = "cancelled"
        o["status"] = status
    return s


def candidates(s, order_id):
    """Show blocked paths as well as estimable paths, in the same order as web/engine.js."""
    o = by_id(s["orders"]).get(order_id)
    if not o:
        raise ValueError("订单不存在")
    graph = defaultdict(list)
    for r in _cargo_manifest(s, excluded=order_id).values():
        graph[r["a"]].append(r)
    own = defaultdict(int)
    for p in parts_by(s["plan"])[order_id]:
        for j in p["legs"]:
            own[j] += p["q"]
    others = defaultdict(list)
    orders = by_id(s["orders"])
    for p in (s.get("plan") or {}).get("parts", []):
        if p["order"] != order_id:
            for rid in p["legs"]:
                others[rid].append(orders[p["order"]])
    stack = [(o["a"], max(ceil(s["hour"]), o.get("readyAt", 0)), [], [], {o["a"]}, 0, [], False)]
    result = []
    visits = 0
    while stack and len(result) < 500 and visits < 50000:
        a, day, legs, times, seen, price, issues, pending = stack.pop()
        visits += 1
        if a == o["b"]:
            if day > hours(o["t"]):
                issues.append("超期")
            if o.get("hold"):
                issues.append(o["hold"])
            if o.get("cancel"):
                issues.append("已取消")
            result.append(
                dict(
                    legs=legs,
                    times=times,
                    p=price,
                    t=day / 24,
                    pending=pending,
                    issues=list(dict.fromkeys(issues)),
                )
            )
            continue
        for r in graph[a]:
            rid = r["id"]
            if r["b"] in seen:
                continue
            errs = issues.copy()
            errs.extend(r["cargoIssues"])
            errs.extend(cargo_issues(o, r))
            if o["cold"] and not r["cold"]:
                errs.append("冷链不完整")
            if r.get("closed"):
                errs.append("服务停用")
            if exact_lot(r) and r["q"] != o["q"]:
                errs.append("需重新询价")
            if not physical(r) and r["q"] - r["used"] - r.get("load", 0) + own[rid] < o["q"]:
                errs.append("运力不足")
            if external_occupancy(r):
                errs.append("已有外部占用")
            if others[rid] and (exclusive(o) or any(exclusive(x) for x in others[rid])):
                errs.append("专车不可合运")
            elif others[rid] and (
                not shareable(o, r)
                or any(
                    not shareable(x, r) or sharing_group(x, r) != sharing_group(o, r)
                    for x in others[rid]
                )
            ):
                errs.append("班次不能混装")
            if r.get("depart") is not None and hours(r["depart"]) < day:
                errs.append("错过班次")
            start = max(day, hours(r.get("depart") or 0))
            end = start + hours(r["t"])
            stack.append(
                (
                    r["b"],
                    end,
                    legs + [rid],
                    times + [[start, end]],
                    seen | {r["b"]},
                    price + tariffs.charge(r, o["q"], end - start),
                    errs,
                    pending or r["pending"],
                )
            )
    return sorted(result, key=lambda p: (bool(p["issues"]), p["p"], p["t"]))


def make_plan(s, parts, objective, optimal, blocked, *, pricing=None, **extra):
    old = s["plan"] or {}
    booked = old.get("rates", {})
    if pricing is None:
        # Execution and cancellation update existing allocations without a new quote.
        pricing = {r["id"]: dict(r, p=booked.get(r["id"], r["p"])) for r in s["resources"]}
    invoice = tariffs.ledger(parts, pricing, booked, s["hour"], by_id(s["orders"]))
    total, costs = invoice["total"], invoice["costs"]
    before, after = parts_by(old), parts_by(dict(parts=parts))
    changed = []
    unassigned = []
    for o in s["orders"]:
        oid = o["id"]
        if not o.get("cancel") and (not after[oid] or any(x.get("waiting") for x in after[oid])):
            unassigned.append(oid)
        if before[oid] != after[oid] or costs.get(oid) != old.get("costs", {}).get(oid):
            changed.append(oid)
    return dict(
        id="P-" + uuid4().hex[:9],
        parts=parts,
        objective=objective,
        optimal=optimal,
        **invoice,
        changed=changed,
        unassigned=unassigned,
        blocked=blocked,
        createdAt=s["hour"],
        delta=total - old.get("total", 0),
        baseId=old.get("id"),
        **extra,
    )


def preview(s, payload, *, excluded_paths=(), seconds=18):
    """Recompute selected suffixes only. A nonselected or locked allocation remains reserved."""
    old = parts_by(s["plan"])
    orders = deepcopy(by_id(s["orders"]))
    rs = by_id(s["resources"])
    h = s["hour"]
    objective = payload.get("objective", "cost")
    if objective not in ("fast", "stable", "cost"):
        raise ValueError("调度目标无效")
    for oid, updates in payload.get("overrides", {}).items():
        if oid not in orders or set(updates) - {
            "q",
            "t",
            "b",
            "a",
            "cold",
            "split",
            "merge",
            "kgPerBox",
            "m3PerBox",
            "conditions",
        }:
            raise ValueError("试算参数有误")
        orders[oid].update(updates)
    idx = {rid: i for i, rid in enumerate(rs)}
    avoid = payload.get("avoid", [])
    via = payload.get("via", [])
    station = payload.get("station")
    if station and (not isinstance(station, str) or not any(r["b"] == station for r in rs.values())):
        raise ValueError("中转节点不存在")
    excluded = {tuple(idx[rid] for rid in path) for path in excluded_paths}
    if any(x not in idx for x in avoid + via):
        raise ValueError("运输资源不存在")
    manual = payload.get("manual", [])
    manual_ids = {p["order"] for p in manual}
    selected = set(payload.get("orderIds") or (manual_ids if manual else orders.keys()))
    if (selected | manual_ids) - orders.keys():
        raise ValueError("订单不存在")
    if not manual_ids <= selected:
        raise ValueError("手动路线与选单范围不一致")
    keep = []
    work = []
    prefixes = {}
    for oid, o in orders.items():
        prev = old[oid]
        moving = any(started(x, h) for x in prev)
        if (
            oid not in selected
            or o.get("lock")
            or (moving and len(prev) > 1)
            or o.get("phase") == "delivered"
        ):
            keep.extend(prev)
            continue
        if o.get("cancel") and not moving:
            continue
        ready = max(ceil(h), ceil(o.get("readyAt", 0)))
        visited = []
        if moving:
            p = prev[0]
            n = started(p, h)
            if (n == len(p["legs"]) and not p.get("waiting") and rs[p["legs"][-1]]["b"] == o["b"]) or o[
                "q"
            ] != p["q"]:
                keep.append(p)
                continue
            prefix = dict(order=oid, q=p["q"], legs=p["legs"][:n], times=deepcopy(p["times"][:n]))
            rid = prefix["legs"][-1]
            visited = [rs[j]["a"] for j in prefix["legs"]]
            if p.get("tracking"):
                prefix["tracking"] = p["tracking"]
                ready = max(ready, ceil(handoff_eta(p["tracking"], rs[rid])))
            elif prefix["times"][-1][1] > h:
                prefix["times"][-1][1] = max(
                    prefix["times"][-1][1], prefix["times"][-1][0] + hours(rs[rid]["t"])
                )
            if not prefix.get("tracking") or prefix["tracking"]["stage"] != "arrived":
                ready = max(ready, prefix["times"][-1][1])
            o.update(a=rs[rid]["b"], split=False)
            if o.get("cancel"):
                o["hold"] = "在途取消，需交接"
            prefixes[oid] = prefix
        work.append(
            dict(
                o,
                ready=ready,
                visited=visited,
                t=hours(o["t"]),
                required=[idx[j] for j in via],
                avoid=[idx[j] for j in avoid],
                requiredStation=station,
                excludedPaths=excluded,
                original=[[idx[j] for j in x["legs"][len(visited) :]] for x in prev],
            )
        )
    if manual_ids - {o["id"] for o in work}:
        raise ValueError("已发运、取消或锁定的订单不能重新锁定")
    if not orders:
        raise ValueError("暂无可调度订单")
    pool = []
    for r in rs.values():
        pool.append(
            dict(
                r,
                t=hours(r["t"]),
                depart=None if r.get("depart") is None else hours(r["depart"]),
                pending=r["pending"] or r.get("closed", False),
            )
        )

    def reserve(p):
        o = orders[p["order"]]
        for j, rid in enumerate(p["legs"]):
            r = pool[idx[rid]]
            # A retained dispatch cannot carry a second order on a different timetable.
            if p.get("tracking") and j < p["tracking"]["started"]:
                r["_unavailable"] = True
            if p.get("times") and _timing_changed(rs[rid], p["times"][j]):
                r["_unavailable"] = True
            if not physical(r):
                r["q"] = max(0, r["q"] - p["q"])
            if reserve_cargo(r, o, p["q"]):
                # A reservation with unknown or exceeded limits leaves no safe spare capacity.
                r["_unavailable"] = True
            if exclusive(o):
                r["_exclusive"] = True
            elif shareable(o, r):
                r.update(_sharingGroup=sharing_group(o, r), prepaid=True)
            else:
                r["_unavailable"] = True

    booked = (s["plan"] or {}).get("rates", {})
    for p in keep + list(prefixes.values()):
        reserve(p)
        # One physical departure has one rate. Keep its booked price while any
        # allocation is retained, including when another order joins or leaves.
        for rid in p["legs"]:
            if rid in booked:
                pool[idx[rid]]["p"] = booked[rid]
    output = list(keep)

    def finish(o, q, legs, starts):
        prefix = prefixes.pop(o["id"], {})
        times = deepcopy(prefix.get("times", []))
        day = o["ready"]
        for j in legs:
            r = pool[j]
            start = starts.get(j, day if r["depart"] is None else r["depart"])
            day = start + r["t"]
            times.append([start, day])
        return dict(
            order=o["id"],
            q=q,
            legs=prefix.get("legs", []) + [pool[j]["id"] for j in legs],
            times=times,
            day=day / 24,
            **({"tracking": prefix["tracking"]} if prefix.get("tracking") else {}),
        )

    if manual:
        chosen = [o for o in work if o["id"] in manual_ids]
        by_order = {o["id"]: i for i, o in enumerate(chosen)}
        costs = defaultdict(int)
        checked = []
        for part in manual:
            i = by_order[part["order"]]
            o = chosen[i]
            legs = part.get("legs", [])
            q = part.get("q", o["q"])
            if type(q) is not int or q <= 0 or not legs or any(j not in idx for j in legs):
                raise ValueError("请选择有效的箱数和运输服务")
            seq = [idx[j] for j in legs]
            checked.append(dict(i=i, q=q, legs=seq))
            for j in seq:
                costs[j] += q
        departures = planner.split_starts(chosen, pool, checked)
        for p in checked:
            i = p["i"]
            item = finish(chosen[i], p["q"], p["legs"], departures[i])
            p["day"] = hours(item["day"])
            output.append(item)
        total = sum(tariffs.charge(pool[j], q, pool[j]["t"], incremental=True) for j, q in costs.items())
        planner.validate(
            dict(orders=chosen, resources=pool, timeUnit="hour"), dict(parts=checked, total=total)
        )
        for part in manual:
            reserve(dict(part, q=part.get("q", orders[part["order"]]["q"])))
        work = [o for o in work if o["id"] not in manual_ids]
    result = dict(parts=[], optimal=True, blocked=[], paths=0, stages=[])
    if work:
        data = dict(orders=work, resources=pool, objective=objective, timeUnit="hour")
        result = planner.validate(data, planner.optimize(data, seconds=seconds))
        departures = planner.split_starts(work, pool, result["parts"])
        for p in result["parts"]:
            i = p["i"]
            output.append(finish(work[i], p["q"], p["legs"], departures[i]))
    for prefix in prefixes.values():
        prefix.update(day=prefix["times"][-1][1] / 24, waiting=True)
        output.append(prefix)
    return make_plan(
        dict(s, orders=list(orders.values())),
        output,
        "manual" if manual else objective,
        result["optimal"],
        [work[i]["id"] for i in result["blocked"]],
        pricing=by_id(pool),
        paths=result["paths"],
        stages=result["stages"],
        orderIds=sorted(selected),
    )
