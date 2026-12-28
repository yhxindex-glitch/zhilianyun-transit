"""Transport pricing. Each service is a single physical departure.

Rates are integer yuan. Scheduling and the MILP pass elapsed hours explicitly;
UI/service records store durations in days. Never bill a departure's start time.
"""

from collections import defaultdict
from math import prod

from cargo_limits import DIMENSIONS, cargo_value


MODES = {"vehicle_day": "整车按天", "batch": "按批", "box": "按箱"}


def mode(r):
    return r.get("billing", "box" if r.get("unit") else "batch")


def days(elapsed_hours):
    return max(1, (round(elapsed_hours) + 23) // 24)


def charge(r, boxes, elapsed_hours, *, rate=None, incremental=False):
    """Whole departure cost, or the additional cost of adding goods to it."""
    if not boxes:
        return 0
    if rate is None:
        rate = r["p"]
    billing = mode(r)
    if billing == "box":
        return boxes * rate
    if incremental and r.get("prepaid"):
        return 0
    if billing == "vehicle_day":
        return rate * days(elapsed_hours)
    if billing == "batch":
        return rate
    raise ValueError("计费方式无效")


def split_cents(cents, weights):
    """Largest remainder with stable ties, using only integer arithmetic."""
    total = sum(weights.values())
    values = {key: divmod(cents * n, total) for key, n in weights.items()}
    extra = cents - sum(a for a, _ in values.values())
    return {
        key: values[key][0] + int(i < extra)
        for i, key in enumerate(sorted(values, key=lambda k: (-values[k][1], k)))
    }


def capacity_weights(service, quantities, orders):
    """Normalize each order's larger load ratio using a common denominator."""
    if mode(service) != "vehicle_day" or len(quantities) < 2:
        return quantities
    limits = {
        unit: cargo_value(service[limit], limit)
        for unit, limit, *_ in DIMENSIONS
        if service.get(limit) is not None
        and all(orders[oid].get(unit) is not None for oid in quantities)
    }
    if not limits:
        return quantities
    common = prod(limits.values())
    return {
        oid: boxes
        * max(cargo_value(orders[oid][unit], unit) * (common // limit) for unit, limit in limits.items())
        for oid, boxes in quantities.items()
    }


def ledger(parts, services, original, hour, orders):
    """One invoice per used service. Snapshot both its rate and the per-order shares."""
    loads = defaultdict(lambda: defaultdict(int))
    elapsed = defaultdict(int)
    rates, billed, charges, shares = {}, {}, {}, {}
    costs = defaultdict(int)
    for part in parts:
        for rid, (start, end) in zip(part["legs"], part["times"]):
            r = services[rid]
            loads[rid][part["order"]] += part["q"]
            elapsed[rid] = max(elapsed[rid], end - start)
            rates[rid] = original.get(rid, r["p"]) if start < hour else r["p"]
    for rid, quantities in loads.items():
        service = services[rid]
        if mode(service) == "vehicle_day":
            billed[rid] = days(elapsed[rid])
        charges[rid] = charge(service, sum(quantities.values()), elapsed[rid], rate=rates[rid])
        weights = capacity_weights(service, quantities, orders)
        shares[rid] = split_cents(charges[rid] * 100, weights)
        for oid, cents in shares[rid].items():
            costs[oid] += cents
    return dict(
        total=sum(charges.values()),
        costs={k: v / 100 for k, v in costs.items()},
        rates=rates,
        billableDays=billed,
        charges=charges,
        sharesCents=shares,
    )


def bind_rate(row, params, existing, carriers):
    """Select the tariff explicitly and only copy a master rate when requested at booking."""
    previous = mode(existing or {})
    carrier = next((c for c in carriers if c["id"] == row.get("carrierId")), {})
    default = carrier.get("dailyRate")
    rebound = not existing or existing.get("carrierId") != row.get("carrierId")
    if "billing" in params:
        billing = params["billing"]
        if billing not in MODES:
            raise ValueError("请选择整车按天、按批或按箱计费")
        if "unit" in params and params["unit"] != (billing == "box"):
            raise ValueError("按箱标记与计费方式不一致")
    elif "unit" in params and (not existing or params["unit"] != existing.get("unit")):
        billing = "box" if params["unit"] else "batch"
    elif rebound and default and "p" not in params and row["mode"] == "公路":
        billing = "vehicle_day"
    else:
        billing = previous
    if billing == "vehicle_day":
        if row["mode"] != "公路":
            raise ValueError("整车按天计费适用于公路班次")
        if "p" not in params and (rebound or previous != billing):
            row["p"] = default
        if not row.get("p"):
            raise ValueError("请填写每车日价或选取已有日价的承运商")
        if not row.get("t") or round(row["t"] * 24) < 1:
            raise ValueError("请填写大于零的占车时间")
    elif existing and previous != billing and "p" not in params:
        raise ValueError("切换计费方式时请核对并填写对应单价")
    row["unit"] = billing == "box"
    row["billing"] = billing


def vehicle_lines(plan, oid=None):
    lines = []
    for rid, n in plan.get("billableDays", {}).items():
        shares = plan["sharesCents"][rid]
        if oid and oid not in shares:
            continue
        lines.append(
            dict(
                id=rid,
                rate=plan["rates"][rid],
                billableDays=n,
                charge=plan["charges"][rid],
                orderCost=shares[oid] / 100 if oid else None,
            )
        )
    return lines
