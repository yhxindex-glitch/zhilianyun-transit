"""Exact per-departure cargo accounting for routing, dispatch and execution."""

from decimal import Decimal
from functools import lru_cache


# Order field, service field, loaded amount, integral units, order label, service label.
DIMENSIONS = (
    ("kgPerBox", "maxKg", "loadKg", 1000, "单箱重量", "限重"),
    ("m3PerBox", "maxM3", "loadM3", 1000000, "单箱体积", "限方"),
)
_FIELDS = {
    field: (scale, label)
    for unit, limit, _, scale, unit_label, limit_label in DIMENSIONS
    for field, label in ((unit, unit_label), (limit, limit_label))
}


@lru_cache(maxsize=4096, typed=True)
def _scaled(value, field):
    scale, label = _FIELDS[field]
    n = Decimal(str(value)) * scale
    if not n.is_finite() or n <= 0 or n != n.to_integral_value():
        raise ValueError(f"{label}须为正数，最多保留{len(str(scale)) - 1}位小数")
    return int(n)


def cargo_value(value, field):
    """Return grams or cubic centimetres, preserving an unrecorded value as None."""
    if value is None:
        return None
    if type(value) not in (int, float):
        raise ValueError(f"{_FIELDS[field][1]}须为数字")
    return _scaled(value, field)


def physical(resource):
    """A measured departure is constrained by mass/volume, never a nominal box count."""
    return resource.get("maxKg") is not None or resource.get("maxM3") is not None


def exact_lot(resource):
    return not physical(resource) and resource.get("exact", False)


def external_occupancy(resource):
    return not physical(resource) and bool(resource.get("used"))


def sharing_group(order, resource):
    """Measured cargo can share a temperature zone. Legacy offers require matching goods."""
    if physical(resource):
        return ("temperature", bool(order.get("cold")))
    return ("goods", order["goods"])


def shareable(order, resource):
    return (
        order.get("merge")
        and not exclusive(order)
        and resource.get("share")
        and resource.get("depart") is not None
        and not exact_lot(resource)
    )


def cargo_remaining(resource, limit):
    value = resource.get(limit)
    if value == 0:
        return 0
    capacity = cargo_value(value, limit)
    if capacity is None:
        return None
    if "_capacityFactor" in resource:
        # Downrate the whole truck before subtracting already booked cargo.
        capacity = int(capacity * Decimal(str(resource["_capacityFactor"])))
    reserved = resource.get("_cargoReserved", {}).get(limit, 0)
    return 0 if reserved is None else max(0, capacity - reserved)


def exclusive(order):
    return "专车" in (order.get("conditions") or ())


def cargo_issues(order, resource, boxes=None):
    """Check one shipment against the service's unreserved physical capacity."""
    q = order["q"] if boxes is None else boxes
    issues = []
    if resource.get("needsSpecs"):
        issues.append("请补齐运力的最大载重和最大容积")
    for unit, limit, _, _, unit_label, limit_label in DIMENSIONS:
        amount = cargo_value(order.get(unit), unit)
        capacity = cargo_remaining(resource, limit)
        if amount is None and capacity is not None:
            issues.append(f"缺少{unit_label}")
        elif amount is not None and capacity is None:
            issues.append(f"缺少运力{limit_label}")
        elif amount is not None and amount * q > capacity:
            issues.append(f"超出{limit_label}")
    missing = set(order.get("conditions") or ()) - set(resource.get("capabilities") or ())
    if missing:
        issues.append("不支持特殊条件 " + "、".join(sorted(missing)))
    group = resource.get("_sharingGroup")
    if group is None and resource.get("reservedGoods") is not None:
        group = ("goods", resource["reservedGoods"])
    if resource.get("_exclusive") or (exclusive(order) and group is not None):
        issues.append("专车不可合运")
    if resource.get("_unavailable"):
        issues.append("该班次不可追加货物")
    if group is not None and (not order.get("merge") or sharing_group(order, resource) != group):
        issues.append("班次不能混装")
    return issues


def reserve_cargo(resource, order, boxes):
    """Record a load on a private service copy, returning any conflict with earlier loads."""
    issues = cargo_issues(order, resource, boxes)
    used = dict(resource.get("_cargoReserved", {}))
    for unit, limit, _, _, _, _ in DIMENSIONS:
        amount = cargo_value(order.get(unit), unit)
        if amount is None or used.get(limit, 0) is None:
            used[limit] = None
        else:
            used[limit] = used.get(limit, 0) + amount * boxes
    resource["_cargoReserved"] = used
    return issues


def cargo_totals(resource):
    """A missing per-box measure makes the corresponding total unknown."""
    totals = {}
    used = resource.get("_cargoReserved", {})
    for _, limit, loaded, scale, _, _ in DIMENSIONS:
        amount = used.get(limit, 0 if resource.get(limit) is not None else None)
        totals[loaded] = None if amount is None else amount / scale
    return totals
