"""Read-only shipment monitoring. No data is sent to external carriers or devices."""

from collections import defaultdict
from math import ceil, exp, floor, sin
from zlib import crc32
import tariffs
from tariffs import split_cents as allocate


MODES = {
    "公路": ("TRK", [72, 9, 4, 3, 12]),
    "铁路": ("RAIL", [67, 13, 8, 3, 9]),
    "海运": ("SEA", [62, 14, 10, 5, 9]),
    "航空": ("AIR", [77, 9, 4, 4, 6]),
    "装卸": ("HND", [0, 65, 15, 0, 20]),
    "仓储": ("WH", [0, 5, 72, 3, 20]),
    "等待": ("HOLD", [0, 0, 80, 0, 20]),
}
ITEMS = ["运费", "转运装卸", "仓储", "保险", "冷链"]


def ledger(plan, rs, oid):
    loads = defaultdict(lambda: defaultdict(int))
    jobs = defaultdict(dict)
    for n, part in enumerate(plan.get("parts", [])):
        for j, rid in enumerate(part["legs"]):
            loads[rid][part["order"]] += part["q"]
            if part["order"] == oid:
                jobs[rid][(n, j)] = part["q"]
    fees = {}
    for rid, weights in jobs.items():
        rate = plan["rates"][rid]
        qty = sum(loads[rid].values())
        if rid in plan.get("sharesCents", {}):
            share = plan["sharesCents"][rid][oid]
        else:
            total = rate * 100 * (qty if rs[rid]["unit"] else 1)
            share = allocate(total, loads[rid])[oid]
        fees.update(allocate(share, weights))
    if sum(fees.values()) != round(plan.get("costs", {}).get(oid, 0) * 100):
        raise ValueError("分段金额与已批准的整单费用不符，请复核调度版本")
    return fees


def breakdown(r, cents, cold, known):
    if tariffs.mode(r) == "vehicle_day":
        return {"按车天计费": cents}
    if known:
        return {"冷库与装卸合计" if r["id"] == "BR5" else "整段报价": cents}
    weights = MODES.get(r["mode"], MODES["公路"])[1].copy()
    if not cold:
        weights[0 if weights[0] else 2] += weights[4]
        weights[4] = 0
    return allocate(cents, dict(zip(ITEMS, weights)))


def effects(events, rid, oid, a, b):
    rows = []
    for e in events:
        if e.get("trackedOrder") and e["trackedOrder"] != oid:
            continue
        if e["status"] == "cancelled":
            continue
        stop = e.get("resolvedAt", e.get("end"))
        if e["at"] >= b or stop is not None and stop <= a:
            continue
        if rid not in e.get("resources", []) and e["target"] not in (rid, oid):
            continue
        rows.append(
            dict(
                id=e["id"],
                name=e["kind"],
                status=e["status"],
                at=e["at"],
                end=stop,
                value=e.get("value", 0),
                note=e.get("note", ""),
            )
        )
    return rows


def temperatures(seed, a, b, now, limits, events):
    if not limits or a >= now or b <= a:
        return []
    low, high = limits
    until = min(b, now)
    step = max(1, ceil((b - a) / 160))
    times = {a, until}
    times.update(a + i * step for i in range(1, 1 + floor((until - a) / step)))
    thermal = [
        e
        for e in events
        if e["name"] in ("制冷故障", "温度超标", "高温") and e["status"] != "scheduled"
    ]
    for e in thermal:
        for h in (e["at"], e["end"]):
            if h is not None and a <= h <= until:
                times.update([h, max(a, h - 0.05)])
    samples = []
    for h in sorted(times):
        temp = (
            (low + high) / 2
            + 0.47 * sin(h * 0.73 + seed % 127)
            + 0.24 * sin(h * 1.81 + seed % 53)
        )
        causes = []
        for e in thermal:
            if e["at"] > h:
                continue
            elapsed = h - e["at"]
            decay = (
                1 if e["end"] is None or h < e["end"] else exp(-(h - e["end"]) / 1.5)
            )
            if e["name"] == "温度超标":
                temp = max(
                    temp, (low + high) / 2 + ((high - low) / 2 + e["value"]) * decay
                )
            elif e["name"] == "制冷故障":
                duration = (
                    elapsed if e["end"] is None else min(elapsed, e["end"] - e["at"])
                )
                temp += min(18, 1.4 * duration) * decay
            else:
                temp += 0.7 * decay
            if decay > 0.01:
                causes.append(e["id"])
        c = round(temp, 1)
        samples.append(
            dict(hour=round(h, 4), value=c, alarm=c < low or c > high, events=causes)
        )
    return samples


def inspect(s, order_id):
    order = next((o for o in s["orders"] if o["id"] == order_id), None)
    if not order:
        raise ValueError("未找到订单")
    plan = s.get("plan") or {}
    rs = {r["id"]: r for r in s["resources"]}
    fees = ledger(plan, rs, order_id)
    h = s["hour"]
    limits = (
        ([-21, -15] if order["goods"] == "冷冻食品" else [2, 8])
        if order["cold"]
        else None
    )
    totals = defaultdict(int)
    rows = []
    batch = 0
    for n, p in enumerate(plan.get("parts", [])):
        if p["order"] != order_id:
            continue
        batch += 1
        for j, (rid, (a, b)) in enumerate(zip(p["legs"], p["times"])):
            r = rs[rid]
            seed = crc32(f"{s['scenario']}:{rid}:{a:g}".encode())
            prefix = MODES.get(r["mode"], ("OPS",))[0]
            equipment = f"SIM-{prefix}-{seed % 100000:05}"
            official = s["scenario"] in ("b02", "custom") or rid in (
                "BR1",
                "BR2",
                "BR3",
                "BR4",
                "BR5",
            )
            cents = fees[n, j]
            values = breakdown(r, cents, order["cold"], official)
            for k, v in values.items():
                totals[k] += v
            events = effects(s.get("events", []), rid, order_id, a, b)
            observation = p.get("tracking")
            actual = observation and observation["leg"] == rid
            if observation or s["scenario"] == "custom":
                samples = []
                equipment = None
            else:
                samples = temperatures(seed, a, b, h, limits, events)
            last = samples[-1] if samples else None
            alarm = any(x["alarm"] for x in samples)
            moving = a < h < b
            state = (
                (
                    "已交付"
                    if j == len(p["legs"]) - 1 and not p.get("waiting")
                    else "已交接"
                )
                if h >= b
                else ("运输中" if moving else "待发运")
            )
            if moving and r["mode"] in ("装卸", "仓储", "等待"):
                state = r["mode"] + "中"
            if p.get("waiting") and j == len(p["legs"]) - 1 and h >= b:
                state = "待接续"
            if observation:
                state = (
                    observation["label"]
                    if actual
                    else ("已交接" if j < observation["started"] else "待发运")
                )
            rows.append(
                dict(
                    id=rid,
                    vehicle=equipment,
                    tracking=observation if actual else None,
                    batch=batch,
                    leg=j + 1,
                    q=p["q"],
                    a=r["a"],
                    b=r["b"],
                    carrier=r["name"],
                    mode=r["mode"],
                    start=a,
                    end=b,
                    status=state,
                    **{
                        k: r[k]
                        for k in (
                            "maxKg",
                            "maxM3",
                            "loadKg",
                            "loadM3",
                            "availableKg",
                            "availableM3",
                        )
                        if k in r
                    },
                    events=events,
                    samples=samples,
                    current=last["value"] if last and moving else None,
                    alarm=alarm,
                    activeAlarm=bool(last and moving and last["alarm"]),
                    cost=cents / 100,
                    billing=tariffs.mode(r),
                    rate=plan["rates"][rid],
                    billableDays=plan.get("billableDays", {}).get(rid),
                    charge=plan.get("charges", {}).get(rid),
                    costItems={k: v / 100 for k, v in values.items()},
                    known=official,
                )
            )
    return dict(
        order=order_id,
        rev=s.get("rev"),
        scenario=s["scenario"],
        hour=h,
        plan=plan.get("id"),
        limits=limits,
        segments=rows,
        alarm=any(r["activeAlarm"] for r in rows),
        cost=sum(fees.values()) / 100,
        items={k: v / 100 for k, v in totals.items()},
        weights={k: v[1] for k, v in MODES.items()},
        tracking=order.get("tracking"),
    )
