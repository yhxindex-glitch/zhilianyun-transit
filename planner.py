"""Day-zero pool scheduling. Each resource row is one physical service."""

from collections import defaultdict
from graphlib import CycleError, TopologicalSorter
from math import gcd
import warnings
from time import monotonic
import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import coo_matrix

import tariffs
from cargo_limits import (
    DIMENSIONS,
    cargo_issues,
    cargo_value,
    cargo_remaining,
    exact_lot,
    exclusive,
    external_occupancy,
    physical,
    reserve_cargo,
    shareable,
    sharing_group,
)


def candidates(o, graph, pool):
    result = []
    stack = [(o["a"], o.get("ready", 0), [], {o["a"], *o.get("visited", [])})]
    if o.get("hold"):
        return result
    visits = 0
    while stack:
        at, day, path, seen = stack.pop()
        visits += 1
        if visits > 20000 or len(result) >= 500:
            raise ValueError("路径过多，请缩小线路范围")
        if at == o["b"]:
            if o.get("requiredStation") and o["requiredStation"] not in seen:
                continue
            if tuple(path) in o.get("excludedPaths", ()):
                continue
            if path and all(j in path for j in o.get("required", ())):
                # A full-lot quotation anywhere in a split route binds every leg.
                if (
                    o["split"]
                    and any(exact_lot(pool[j]) for j in path)
                    and any(
                        (not physical(pool[j]) and o["q"] > pool[j]["q"]) or cargo_issues(o, pool[j])
                        for j in path
                    )
                ):
                    continue
                result.append((path, day))
            continue
        for j in graph[at]:
            r = pool[j]
            if j in o.get("avoid", ()):
                continue
            if r["b"] in seen or (o["cold"] and not r["cold"]):
                continue
            start = day if r.get("depart") is None else r["depart"]
            if start < day or start + r["t"] > o["t"]:
                continue
            if exact_lot(r) and o["q"] != r["q"]:
                continue
            if not physical(r) and not o["split"] and o["q"] > r["q"]:
                continue
            if cargo_issues(o, r, 1 if o["split"] and not exact_lot(r) else o["q"]):
                continue
            stack.append((r["b"], start + r["t"], path + [j], seen | {r["b"]}))
    return result


def _added_cost(data, service, qty):
    # The standalone day-zero planner accepts days. Its scheduling adapter uses hours.
    duration = service["t"] if data.get("timeUnit") == "hour" else service["t"] * 24
    return tariffs.charge(service, qty, duration, incremental=True)


def _hour_input(data):
    """Normalize the standalone planner's fractional day inputs before path search."""
    if data.get("timeUnit") == "hour" or not any(type(r["t"]) is float for r in data["resources"]):
        return None

    def convert(record, fields):
        row = dict(record)
        for key in fields:
            value = row.get(key)
            if value is None:
                continue
            if (
                type(value) not in (float, int)
                or not 0 <= value <= 100000
                or abs(24 * value - round(24 * value)) > 0.0001
            ):
                raise ValueError("运输时间须能换算为整小时")
            row[key] = round(24 * value)
        return row

    return dict(
        data,
        timeUnit="hour",
        orders=[convert(o, ("t", "ready")) for o in data["orders"]],
        resources=[convert(r, ("t", "depart")) for r in data["resources"]],
    )


def split_starts(orders, services, parts):
    """Make one vehicle wait for all its feeders before its single departure."""
    predecessors = defaultdict(set)
    for p in parts:
        i = p["i"]
        if not orders[i]["split"]:
            continue
        for prev, j in zip(p["legs"], p["legs"][1:]):
            predecessors[i, j].add((i, prev))
    starts = defaultdict(dict)
    try:
        for i, j in TopologicalSorter(predecessors).static_order():
            ready = max(
                (starts[i][k] + services[k]["t"] for _, k in predecessors[i, j]),
                default=orders[i].get("ready", 0),
            )
            fixed = services[j].get("depart")
            if fixed is not None and fixed < ready:
                raise ValueError("分批货物无法赶上后续班次")
            starts[i][j] = ready if fixed is None else fixed
    except CycleError as exc:
        raise ValueError("分批运输存在循环接驳") from exc
    return starts


def _split_constraints(o, rs, routes, var, constraint, fast):
    """Synchronize flexible departures only where different feeders can converge."""
    horizon = o["t"]
    feeders = defaultdict(set)
    for _, _, unit, path, _ in routes:
        if unit < o["q"]:
            for prev, j in zip(path, path[1:]):
                if rs[j].get("depart") is None:
                    feeders[j].add(prev)
    clocks = {j: var(horizon) for j, prev in feeders.items() if len(prev) > 1}
    for _, flow, unit, path, arrival in routes:
        if unit == o["q"] or clocks.keys().isdisjoint(path):
            if fast is not None:
                fast.append((flow, unit * arrival))
            continue
        active = var()
        constraint([(flow, 1), (active, -o["q"])], -np.inf, 0)
        clock, offset = None, o.get("ready", 0)
        # Each active path must reach its next shared or fixed service in time.
        for j in [*path, None]:
            fixed = horizon if j is None else rs[j].get("depart")
            if fixed is not None or j in clocks:
                terms = [(active, horizon + offset)]
                if clock is not None:
                    terms.append((clock, 1))
                if j in clocks:
                    terms.append((clocks[j], -1))
                constraint(terms, -np.inf, horizon + (fixed or 0))
                if j is None:
                    break
                clock, offset = clocks.get(j), fixed or 0
            offset += rs[j]["t"]
        if fast is None:
            continue
        fast.append((flow, offset))
        if clock is not None:
            # Exact box-hours after waiting. Binary expansion keeps the product
            # of the quantity and the shared departure time linear.
            terms = [(flow, -1)]
            for k in range(o["q"].bit_length()):
                bit, time = var(), var(horizon)
                terms.append((bit, 1 << k))
                constraint([(clock, 1), (bit, horizon), (time, -1)], -np.inf, horizon)
                fast.append((time, 1 << k))
            constraint(terms, 0, 0)


def optimize(data, seconds=18):
    normalized = _hour_input(data)
    if normalized is not None:
        plan = optimize(normalized, seconds)
        for part in plan["parts"]:
            part["day"] /= 24
        return plan
    orders, rs = data["orders"], data["resources"]
    if not 1 <= len(orders) <= 300 or len(rs) > 1200:
        raise ValueError("单次最多 300 单、1200 条服务")
    graph = defaultdict(list)

    def integer(n, limit=100000):
        if type(n) is not int or not 0 <= n <= limit:
            raise ValueError("数量、价格和天数必须为非负整数")

    for j, r in enumerate(rs):
        if not physical(r):
            integer(r["q"])
            integer(r["used"])
        integer(r["t"], 2400000 if data.get("timeUnit") == "hour" else 100000)
        integer(r["p"], 10000000)
        if r.get("depart") is not None:
            integer(r["depart"], 2400000 if data.get("timeUnit") == "hour" else 100000)
        if not r["pending"] and not r.get("closed") and (physical(r) or (not r["used"] and r["q"])):
            graph[r["a"]].append(j)
    cap = []
    cost = []
    lo = []
    hi = []
    row = []
    col = []
    coef = []

    def var(maximum=1, price=0):
        cap.append(maximum)
        cost.append(price)
        return len(cap) - 1

    def constraint(terms, lower, upper):
        for v, k in terms:
            row.append(len(lo))
            col.append(v)
            coef.append(k)
        lo.append(lower)
        hi.append(upper)

    accept = []
    routes = []
    groups = defaultdict(lambda: defaultdict(list))
    preference = []
    for i, o in enumerate(orders):
        q = o["q"]
        integer(q)
        integer(o["priority"], 3)
        integer(o["t"])
        if not q:
            raise ValueError("订单箱数必须大于零")
        yes = var()
        accept.append(yes)
        terms = [(yes, -q)]
        per_box = {
            limit: cargo_value(o[field], field)
            for field, limit, *_ in DIMENSIONS
            if o.get(field) is not None
        }
        start = len(routes)
        for legs, day in candidates(o, graph, rs):
            # A full-lot quotation may never be partially consumed.
            unit = 1 if o["split"] and not any(exact_lot(rs[j]) for j in legs) else q
            v = var(q // unit, unit * sum(rs[j]["p"] for j in legs if tariffs.mode(rs[j]) == "box"))
            routes.append((i, v, unit, legs, day))
            if data.get("objective") == "fast" and not o["split"]:
                preference.append((v, unit * day))
            if data.get("objective") == "stable" and o.get("original") and legs not in o["original"]:
                preference.append((v, unit))
            if len(routes) > 6000:
                raise ValueError("候选路线超过 6000 条，请分批试算")
            terms.append((v, unit))
            for j in legs:
                r = rs[j]
                key = sharing_group(o, r) if shareable(o, r) else ("single", i)
                groups[j][key].append((v, unit, per_box))
        if o["split"]:
            fast = preference if data.get("objective") == "fast" else None
            _split_constraints(o, rs, routes[start:], var, constraint, fast)
        constraint(terms, 0, 0)
    # One dispatch can serve one compatible group. A fixed fee is paid once.
    for j, by_group in groups.items():
        r = rs[j]
        flags = []
        for bookings in by_group.values():
            flag = var(1, 0 if tariffs.mode(r) == "box" else _added_cost(data, r, 1))
            flags.append((flag, 1))
            if not physical(r):
                constraint([(v, u) for v, u, _ in bookings] + [(flag, -r["q"])], -np.inf, 0)
                continue
            # Each physical dimension activates the same group, so a truck
            # is charged once even when many paths and orders use it.
            for _, limit, *_ in DIMENSIONS:
                available = cargo_remaining(r, limit)
                if available is None:
                    continue
                terms = [(v, u * measures[limit]) for v, u, measures in bookings]
                divisor = gcd(*(amount for _, amount in terms))
                # Keep a tiny parcel on a large vehicle numerically well-scaled.
                maximum = min(available, sum(cap[v] * amount for v, amount in terms))
                constraint(
                    [(v, amount // divisor) for v, amount in terms]
                    + [(flag, -(maximum // divisor))],
                    -np.inf, 0,
                )
        constraint(flags, 0, 1)

    def solve(obj, timeout):
        mat = coo_matrix((coef, (row, col)), shape=(len(lo), len(cap))).tocsc()
        # Keep HiGHS from creating a new native worker pool for each HTTP worker.
        # SciPy passes through this HiGHS option with a generic warning.
        with warnings.catch_warnings():
            warnings.filterwarnings(
                "ignore",
                message=r"Unrecognized options detected: .*'threads'.*",
                category=RuntimeWarning,
            )
            return milp(
                obj,
                integrality=np.ones(len(cap)),
                bounds=Bounds(0, cap),
                constraints=LinearConstraint(mat, lo, hi),
                options={"time_limit": timeout, "mip_rel_gap": 0.0, "threads": 1},
            )

    deadline = monotonic() + seconds
    best = np.zeros(len(cap), dtype=int)
    optimal = True
    stages = []
    for rank in range(4):
        ids = [accept[i] for i, o in enumerate(orders) if o["priority"] == rank]
        if ids:
            stages.append((ids, "ABNC"[rank]))
    if preference:
        stages.append((None, data["objective"]))
    stages.append((None, "cost"))
    done = []
    for ids, name in stages:
        remaining = deadline - monotonic()
        if remaining <= 0:
            optimal = False
            break
        obj = np.zeros(len(cap))
        if ids:
            obj[ids] = -1
        elif name != "cost":
            for v, w in preference:
                obj[v] = w
        else:
            obj[:] = cost
        ans = solve(obj, remaining)
        if ans.x is not None:
            sol = np.rint(ans.x).astype(int)
            if obj @ sol <= obj @ best:
                best = sol
        if not ans.success:
            if ans.status != 1:
                raise ValueError("求解失败，请核对订单和资源")
            optimal = False
            break
        done.append(name)
        if ids:
            count = int(sum(best[ids]))
            constraint([(v, 1) for v in ids], count, count)
        elif name != "cost":
            score = int(obj @ best)
            constraint(preference, score, score)
    parts = [dict(i=i, q=int(best[v]) * u, legs=legs, day=t) for i, v, u, legs, t in routes if best[v]]
    loads = defaultdict(int)
    departures = split_starts(orders, rs, parts)
    for part in parts:
        last = part["legs"][-1]
        starts = departures[part["i"]]
        if last in starts:
            part["day"] = starts[last] + rs[last]["t"]
        for j in part["legs"]:
            loads[j] += part["q"]
    total = sum(_added_cost(data, rs[j], q) for j, q in loads.items())
    eligible = {i for i, *_ in routes}
    return dict(
        parts=parts,
        total=total,
        optimal=optimal,
        stages=done,
        paths=len(routes),
        blocked=[i for i in range(len(orders)) if i not in eligible],
    )


def validate(data, res):
    """Replay each shipment and reconstruct costs independently of the MILP."""
    normalized = _hour_input(data)
    if normalized is not None:
        parts = [dict(part, day=round(part["day"] * 24)) for part in res["parts"]]
        if any(a["day"] != b["day"] / 24 for a, b in zip(res["parts"], parts)):
            raise ValueError("未通过到货时间复核")
        validate(normalized, dict(res, parts=parts))
        return res
    os, rs = data["orders"], data["resources"]
    sums = defaultdict(int)
    loads = defaultdict(int)
    members = defaultdict(set)
    manifest = {}
    departures = split_starts(os, rs, res["parts"])

    def require(ok):
        if not ok:
            raise ValueError("未通过运力与费用复核")

    for part in res["parts"]:
        i, q = part["i"], part["q"]
        o = os[i]
        require(q > 0 and (o["split"] or q == o["q"]))
        sums[i] += q
        loc = o["a"]
        day = o.get("ready", 0)
        require(not o.get("hold") and all(j in part["legs"] for j in o.get("required", ())))
        seen = {loc, *o.get("visited", [])}
        require(tuple(part["legs"]) not in o.get("excludedPaths", ()))
        for j in part["legs"]:
            r = rs[j]
            require(j not in o.get("avoid", ()) and r["b"] not in seen)
            seen.add(r["b"])
            require(r["a"] == loc and not r["pending"] and not r.get("closed") and not external_occupancy(r))
            require(not o["cold"] or r["cold"])
            require(not exact_lot(r) or r["q"] == q == o["q"])
            issues = reserve_cargo(manifest.setdefault(j, dict(r)), o, q)
            if issues:
                raise ValueError("未通过运力与费用复核，" + "、".join(issues))
            start = departures[i].get(j, r.get("depart"))
            if start is not None:
                require(day <= start)
                day = start
            day += r["t"]
            loc = r["b"]
            members[j].add(i)
            loads[j] += q
        require(not o.get("requiredStation") or o["requiredStation"] in seen)
        require(loc == o["b"] and day == part["day"] and day <= o["t"])
    for i, q in sums.items():
        require(q == os[i]["q"])
    cost = 0
    for j, q in loads.items():
        r = rs[j]
        ids = members[j]
        require(physical(r) or q <= r["q"])
        if len(ids) > 1:
            if any(exclusive(os[i]) for i in ids):
                raise ValueError("未通过运力与费用复核，专车不可合运")
            require(all(shareable(os[i], r) for i in ids))
            require(len({sharing_group(os[i], r) for i in ids}) == 1)
        cost += _added_cost(data, r, q)
    require(cost == res["total"])
    return res
