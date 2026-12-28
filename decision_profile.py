"""Read-only experience for an order. Only aggregate, non-identifying fields leave here."""

import re
from collections import defaultdict
from math import isfinite
from unicodedata import normalize

import business_profiles
from scheduling import by_id, hours, parts_by

MATCH_LABELS = {
    "pack": "品名仅包装规格不同",
    "handling": "冷藏要求与特殊发运条件一致",
    "size": "冷藏要求一致且单箱重量和体积差异均在 20% 内",
}

GUIDANCE = """
customerProfile 是按当前业务时点统计的客户与货品履约经验。customer.status 中 returning 有往来，new 为档案标记的新客，unknown 为资料不足。level 仅为调度等级。先尊重本次明确目标、预算、交期和货物条件。优先参考同客户记录，新客或资料稀少时看 sameGoods 同货品、similarGoods 可比经验。basis 中 pack 仅包装规格不同，handling 仅冷藏及特殊条件一致，size 仅冷藏要求一致且单箱重量与体积均相差不超过20%，不可据此断言同品类。不能把过往选线、等级或历史延误当作客户偏好、未来概率或承诺。客户与货品的重叠记录 overlap 不可累加。routes 按 ordinal 对应候选顺序，比较可比记录数量 count 和延误 delayed，signed 是其中全批签收的整单数，其他是历史区段记录。整单逾期不能归因于单一承运商。无样本不能说从未延误，样本少应提示局限。source=sample 是样例。给出与当前决策有关的简明依据，缺少客户偏好时建议核实收货时间与加急预算。
引用可比运输时，以 similarGoods.matchedBy 的中文说明为准。未列出的匹配条件一律不能声称满足。特别是发运条件相同不能推断历史货物重量、体积也相近。每个候选只用自身的匹配记录，跨路线可能共用区段，不能简单加总。
""" + business_profiles.GUIDANCE


def _numeric(value):
    return type(value) in (int, float) and isfinite(value)


def _lane(row, name="name"):
    return tuple(row.get(key) for key in (name, "a", "b", "mode"))


def _paths(parts, resources):
    return {
        tuple(_lane(resources[rid]) for rid in p["legs"])
        for p in parts
        if p.get("legs") and all(r in resources for r in p["legs"])
    }


def _observations(s, oid, resources, lane_delays):
    """Prefer confirmed receipts. A timetable alone is never proof of delivery."""
    now = s.get("hour", 0)
    parts = parts_by(s.get("plan"))
    seen = {oid}
    for order in s["orders"]:
        key = order["id"]
        rows = parts[key]
        if key in seen or order.get("cancel") or not rows:
            continue
        reports = [p.get("tracking") or {} for p in rows]
        if not all(
            r.get("stage") == "signed" and _numeric(r.get("at")) and r["at"] <= now
            for r in reports
        ):
            continue
        seen.add(key)
        late = max(r["at"] for r in reports) > hours(order["t"])
        yield order, late, True, _paths(rows, resources)

    for row in s.get("past", ()):
        key = row.get("order") or row.get("orderId") or row.get("id")
        if (
            not key
            or key in seen
            or row.get("id") in seen
            or row.get("cancel")
            or row.get("phase") not in (None, "delivered")
        ):
            continue
        day = row.get("day")
        elapsed = row.get("actual", row.get("days"))
        delay = row.get("delay")
        if (
            not _numeric(day)
            or not _numeric(elapsed)
            or elapsed < 0
            or (day + elapsed) * 24 > now
        ):
            continue
        if not _numeric(delay):
            if not _numeric(row.get("t")):
                continue
            delay = elapsed - row["t"]
        seen.add(key)
        if row.get("id"):
            seen.add(row["id"])
        lane = _lane(row, "carrier")
        if all(lane):
            lane_delays[lane].append(delay)
        yield row, delay > 0, False, {lane} if all(lane) else set()


def _goods(value):
    return "".join(normalize("NFKC", value or "").casefold().split())


_PACK = re.compile(r"\(?\d+(?:\.\d+)?(?:公斤|千克|克|毫升|升|kg|g|ml|l)\)?$")


def _match(order, row):
    """Require compatible handling. A shared generic label like 'ambient' is insufficient."""
    if "cold" in row and row["cold"] != order.get("cold", False):
        return
    wanted = set(order.get("conditions") or ())
    if "conditions" in row and set(row["conditions"] or ()) != wanted:
        return
    current, past = _goods(order.get("goods")), _goods(row.get("goods"))
    if (order.get("productId") and order["productId"] == row.get("productId")) or (
        current and current == past
    ):
        return "same"
    # Old shipment rows can lack structured measurements. Avoid keyword,
    # substring or model-based guesses: only strip explicit pack amounts.
    if current and past and any(c.isdigit() for c in current + past):
        name = _PACK.sub("", current)
        if len(name) >= 2 and name == _PACK.sub("", past):
            return "pack"
    if "cold" not in row or ("conditions" not in row and wanted):
        return
    if wanted:
        return "handling"
    if all(
        _numeric(order.get(k))
        and _numeric(row.get(k))
        and order[k] > 0
        and 0.8 <= row[k] / order[k] <= 1.2
        for k in ("kgPerBox", "m3PerBox")
    ):
        return "size"


def _groups():
    return {
        k: dict(count=0, delayed=0, signed=0)
        for k in ("customer", "sameGoods", "similarGoods")
    }


def build(s, oid, options=()):
    return with_lane_history(s, oid, options)[0]


def with_lane_history(s, oid, options=()):
    """Use the same cutoff and exclusions for general lane risk and matched records."""
    lane_delays = defaultdict(list)
    order = by_id(s["orders"])[oid]
    client = next((c for c in s.get("clients", ()) if c["name"] == order["name"]), {})
    level = order.get("level") or client.get("level")
    level = level if level in ("A", "B", "N", "C") else None
    resources = by_id(s.get("resources", ()))
    paths = [_paths(x.get("parts") or [x], resources) for x in options]
    lanes = [{leg for path in group for leg in path} for group in paths]
    routes = [dict(ordinal=i + 1, overlap=0, **_groups()) for i in range(len(paths))]
    profile = dict(
        source="sample"
        if s.get("scenario", "custom") != "custom" or s.get("sampleData")
        else "workspace",
        routes=routes,
        overlap=0,
        **_groups(),
    )
    matches = [set() for _ in range(len(routes) + 1)]
    for row, delayed, signed, history in _observations(s, oid, resources, lane_delays):
        groups = []
        if (
            client.get("id") == row["clientId"]
            if row.get("clientId")
            else row.get("name") == order["name"]
        ):
            groups.append("customer")
        match = _match(order, row)
        if match:
            groups.append("sameGoods" if match == "same" else "similarGoods")
        if not groups:
            continue
        buckets = [(0, profile)]
        for index, route in enumerate(routes):
            # An order-level observation only supports the entire matching path.
            applicable = (
                history == paths[index]
                if signed
                else not history.isdisjoint(lanes[index])
            )
            if history and applicable:
                buckets.append((index + 1, route))
        for i, bucket in buckets:
            if match in MATCH_LABELS:
                matches[i].add(match)
            if len(groups) > 1:
                bucket["overlap"] += 1
            for name in groups:
                stat = bucket[name]
                stat["count"] += 1
                stat["delayed"] += int(delayed)
                stat["signed"] += int(signed)
    customer = profile["customer"]
    status = "unknown"
    if customer["count"] or (client.get("num") or 0) > 0:
        status = "returning"
    elif client and level == "N":
        status = "new"
    customer.update(level=level, status=status)
    for bucket, criteria in zip([profile, *routes], matches, strict=True):
        bucket["similarGoods"].update(
            basis=sorted(criteria),
            matchedBy=[MATCH_LABELS[k] for k in sorted(criteria)],
        )
    business_profiles.attach(s, order, client, options, resources, profile)
    return profile, lane_delays


def _summary(item):
    count, signed = item["count"], item["signed"]
    units = []
    if count > signed:
        units.append(f"{count - signed} 段")
    if signed:
        units.append(f"{signed} 笔签收订单")
    return "及".join(units) + f"，其中 {item['delayed']} 次延误"


def _same_set(group):
    return (
        group["overlap"] > 0
        and group["overlap"]
        == group["customer"]["count"]
        == group["sameGoods"]["count"]
        and not group["similarGoods"]["count"]
    )


def reasons(profile, ordinal=None):
    """Readable, verifiable evidence. Do not expose another customer's identity."""
    customer = profile["customer"]
    if _same_set(profile):
        first = f"本客户同货品有 {_summary(customer)}。两项统计完全重叠，不能累加。"
    elif customer["count"]:
        first = f"本客户过往运输有 {_summary(customer)}。"
    elif customer["status"] == "new":
        first = "客户档案标为新客，尚无本客户的已完成运输记录。"
    elif customer["status"] == "returning":
        first = "客户档案有往来记录，缺少可核实的运输明细。"
    else:
        first = "暂无本客户的已完成运输记录。"
    if customer["level"] in ("A", "B", "C"):
        first = f"调度等级 {customer['level']}。" + first
    lines = [("样例数据 · " if profile["source"] == "sample" else "") + first]
    if profile["sameGoods"]["count"] and not _same_set(profile):
        lines.append(f"同货品有 {_summary(profile['sameGoods'])}。")
    similar = profile["similarGoods"]
    if similar["count"]:
        why = "或".join(similar["matchedBy"])
        lines.append(f"可比运输记录有 {_summary(similar)}。仅按{why}匹配。")
    if profile["overlap"] and not _same_set(profile):
        lines.append(f"客户和货品统计中有 {profile['overlap']} 条重叠记录，不能累加。")
    if not (similar["count"] or profile["sameGoods"]["count"]):
        lines.append("未找到同货品或运输条件可比的已完成记录。")
    for route in profile["routes"]:
        if ordinal is not None and route["ordinal"] != ordinal:
            continue
        label = "本路线" if ordinal is not None else f"方案 {route['ordinal']}"
        if _same_set(route):
            lines.append(f"{label} · 本客户同货品 {_summary(route['customer'])}。")
            continue
        parts = [
            name + " " + _summary(route[key])
            for key, name in (
                ("customer", "本客户"),
                ("sameGoods", "同货品"),
                ("similarGoods", "可比运输"),
            )
            if route[key]["count"]
        ]
        if parts:
            lines.append(label + " · " + "。".join(parts) + "。")
        elif customer["count"] or similar["count"] or profile["sameGoods"]["count"]:
            lines.append(f"{label}暂无与本客户或货品匹配的记录。")
    return [*business_profiles.reasons(profile, ordinal), *lines]
