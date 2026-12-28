"""Cost/ETA alternatives for an already validated, single-order choice set.

Price is the shipment's own allocation, including its share of any shared
trucks. Arrival is when its *last* batch arrives, in business-clock hours.
Neither an invoice to the customer nor the cost of the entire fleet belongs
in this comparison.
"""

from math import isfinite


def _point(row, deadline):
    cost = row.get("cost", row.get("p"))
    arrival = row.get("arrival")
    if (
        not all(
            type(n) in (int, float) and isfinite(n) and n >= 0 for n in (cost, arrival)
        )
        or arrival > deadline
        or row.get("pending")
        or row.get("issues")
        or any(p.get("waiting") for p in row.get("parts", ()))
    ):
        return None
    return round(cost * 100), arrival, row.get("activeCount", 0)


def _advice(kind, cost_delta, time_delta, slack, active):
    if kind == "faster":
        text = "先问客户提前收货是否有价值，再确认可接受的加急预算并单独核价。"
    elif kind == "cheaper":
        text = "请客户确认较晚的收货时间能否接受，再核算可下调的报价。"
    elif cost_delta and time_delta:
        text = "本单成本更低且预计更早送达，可与客户确认提前收货窗口。"
    elif cost_delta:
        text = "预计到达时间相同，可复核运输条件后优先考虑节省成本。"
    else:
        text = "本单成本不变，可与客户确认能否提前收货。"
    if slack == 0:
        text += "该方案没有交期余量，需预留应急安排。"
    if active:
        text += "有异常仍在影响路线，承诺前请向承运商复核。"
    return text


def compare(options, deadline, base=0):
    """Return at most two opportunities; ordinals always refer to the input.

    Retain the non-dominated options across price, ETA and active exposure.
    Within each direction, prefer the most time gained per additional cent
    or the most cents saved per hour of extra transit. No assumption about
    the customer's willingness to pay is needed.
    """
    points = [_point(row, deadline) for row in options]
    if not 0 <= base < len(points) or points[base] is None:
        return []
    original, eta, _ = points[base]
    best = {}
    for index, point in enumerate(points):
        if index == base or point is None:
            continue
        if any(
            other and other != point and all(a <= b for a, b in zip(other, point))
            for other in points
        ):
            continue
        cost, arrival, active = point
        dc, dt = cost - original, arrival - eta
        if dc >= 0 and dt >= 0:
            continue
        if dc <= 0 and dt <= 0:
            kind, rank = "better", (active, dc, dt)
        elif dc > 0:
            kind, rank = "faster", (dt / dc, active, dt)
        else:
            kind, rank = "cheaper", (dc / dt, active, dc)
        if kind in best and rank >= best[kind][0]:
            continue
        slack = deadline - arrival
        best[kind] = (
            rank,
            dict(
                ordinal=index + 1,
                baseOrdinal=base + 1,
                kind=kind,
                costDelta=dc / 100,
                costDeltaPct=round(dc * 100 / original, 2) if original else None,
                arrivalDelta=dt,
                slackHours=slack,
                activeCount=active,
                advice=_advice(kind, dc, dt, slack, active),
            ),
        )
    return [best[k][1] for k in ("better", "faster", "cheaper") if k in best][:2]


def by_base(options, deadline, evidence):
    """Precompute every perspective so switching plans does not bill a new call."""
    counts = {row["id"]: row["activeCount"] for row in evidence}
    rows = [dict(o, activeCount=counts[o["id"]]) for o in options]
    return {row["id"]: compare(rows, deadline, i) for i, row in enumerate(rows)}
