"""Customer defaults, reusable shipment specifications and booked snapshots."""

from decimal import Decimal, InvalidOperation

CARGO = ("kgPerBox", "m3PerBox", "conditions")
CAPACITY = ("maxKg", "maxM3", "capabilities")
PROFILES = {"product": (*CARGO, "clientId"), "carrier": (*CAPACITY, "dailyRate")}
DETAILS = {
    "kgPerBox": ("每箱重量", 3),
    "m3PerBox": ("每箱体积", 6),
    "maxKg": ("最大载重", 3),
    "maxM3": ("最大容积", 6),
}


def measure(k, v):
    if v is None or v == "":
        return None
    label, digits = DETAILS[k]
    try:
        value = Decimal(str(v))
        if (
            not value.is_finite()
            or not 0 < value <= 100000000
            or value.quantize(Decimal(1).scaleb(-digits)) != value
        ):
            raise ValueError
        return float(value)
    except (ValueError, InvalidOperation):
        raise ValueError(f"{label}须为正数，最多保留 {digits} 位小数，未知请留空") from None


def tags(v):
    if v is None:
        return []
    if not isinstance(v, list) or len(v) > 32:
        raise ValueError("发运条件须为标签列表，最多 32 项")
    result = []
    for tag in v:
        if (
            not isinstance(tag, str)
            or not 0 < len(tag.strip()) <= 40
            or not tag.isprintable()
            or "|" in tag
        ):
            raise ValueError("每个发运条件应为 1 至 40 个可显示字符，不含竖线")
        if tag.strip() not in result:
            result.append(tag.strip())
    return result


def validate(k, v):
    if k == "dailyRate":
        if v in (None, ""):
            return None
        if type(v) is not int or not 1 <= v <= 10000000:
            raise ValueError("整车日价须为 1 至 10000000 元的整数")
        return v
    if k in DETAILS:
        return measure(k, v)
    if k in ("conditions", "capabilities"):
        return tags(v)
    if k == "cold":
        if type(v) is not bool:
            raise ValueError("冷藏选项无效")
        return v
    if v is None or v == "":
        return None
    if not isinstance(v, str) or len(v) > 96:
        raise ValueError("主档编号无效")
    return v.strip() or None


def find(rows, key, label):
    row = next((x for x in rows if x["id"] == key), None)
    if not row:
        raise ValueError(f"未找到{label}档案 {key}")
    return row


def profile(s, k, p, rid, prior):
    table = s[k + "s"]
    title = "货品" if k == "product" else "承运商"
    entity = dict(prior or {"id": rid, "cold": False})
    name = p.get("name", entity.get("name"))
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 160:
        raise ValueError(f"请核对{title}名称")
    entity["name"] = name.strip()
    for key in (*PROFILES[k], "cold"):
        if key in p:
            entity[key] = validate(key, p[key])
    if k == "product":
        entity.setdefault("clientId", None)
        if entity["clientId"]:
            find(s["clients"], entity["clientId"], "客户")
        if (
            prior
            and entity["clientId"] != prior.get("clientId")
            and any(o.get("productId") == rid for o in s["orders"])
        ):
            raise ValueError("货品已被订单引用，无法更改所属客户，请新建货品")
    if any(
        x["id"] != rid and x["name"] == entity["name"] and x.get("clientId") == entity.get("clientId")
        for x in table
    ):
        raise ValueError(f"{title}名称重复")
    if prior:
        prior.update(entity)
    else:
        table.append(entity)
    return rid


def snapshot(s, k, p, row, existing, importing=False, *, restore_snapshot=False):
    """Validate every link. Restored bookings retain unknown values even if defaults have changed."""
    if k == "client":
        fields = (*CARGO, "cold")
    elif k == "order":
        fields = (*CARGO, "productId")
        if "productId" in p:
            row["productId"] = validate("productId", p["productId"])
        client = next((c for c in s["clients"] if c["name"] == row.get("name")), {})
        product = {}
        product_id = row.get("productId")
        if product_id:
            product = find(s["products"], product_id, "货品")
            if product.get("clientId"):
                owner = find(s["clients"], product["clientId"], "客户")
                if row.get("name") and row["name"] != owner["name"]:
                    raise ValueError("所选货品不属于该客户")
                client = owner
                row["name"] = owner["name"]
        changed = (
            not existing
            or existing.get("productId") != product_id
            or row.get("name") != existing.get("name")
        )
        if changed and not restore_snapshot:
            if existing:
                for field in (*CARGO, "cold"):
                    if field not in p:
                        row.pop(field, None)
                row.setdefault("cold", False)
            if product:
                row["goods"] = product["name"]
            for key in CARGO[:2]:
                value = product.get(key) or client.get(key)
                if value is not None:
                    row[key] = value
            if "conditions" in client or "conditions" in product:
                row["conditions"] = tags(
                    list(dict.fromkeys([*client.get("conditions", []), *product.get("conditions", [])]))
                )
            if "cold" not in p and (client.get("cold") or product.get("cold")):
                row["cold"] = True
    else:
        fields = (*CAPACITY, "carrierId")
        if "carrierId" in p:
            row["carrierId"] = validate("carrierId", p["carrierId"])
        if existing and row.get("carrierId") != existing.get("carrierId"):
            for field in (*CAPACITY, "cold"):
                if field not in p:
                    row.pop(field, None)
            row.setdefault("cold", False)
        if row.get("carrierId"):
            carrier = find(s["carriers"], row["carrierId"], "承运商")
            if not restore_snapshot and (not existing or row["carrierId"] != existing.get("carrierId")):
                row["name"] = carrier["name"]
                for key in (*CAPACITY, "cold"):
                    if key in carrier and key not in p:
                        row[key] = carrier[key]
    if importing and k in ("order", "resource"):
        if k == "order" and p.get("goods"):
            row["goods"] = p["goods"].strip()
        if k == "resource" and p.get("name"):
            row["name"] = p["name"].strip()
    for key in fields:
        if key in p:
            row[key] = validate(key, p[key])


def guard_delete(s, kind, key):
    links = {
        "product": ("orders", "productId", "货品已被订单引用"),
        "carrier": ("resources", "carrierId", "承运商已关联运输服务"),
        "client": ("products", "clientId", "客户尚有关联货品"),
    }
    if kind in links:
        table, field, message = links[kind]
        if any(r.get(field) == key for r in s[table]):
            raise ValueError(message)


def exercise_equipment(s):
    """Physical specifications belong only to the shipped fictional fixtures.

    Match original identifiers and names before filling old exercise snapshots.
    Imported or user-entered quotes cannot be assigned invented measurements.
    """
    scenario = s.get("scenario")
    if s.get("equipmentVersion") or scenario not in {"world", "network", "joint", "b02", "fleet", "mixed"}:
        return
    from simulation import seed

    template = seed(scenario)
    for table, master, link, keys in (
        ("orders", "products", "productId", CARGO[:2]),
        ("resources", "carriers", "carrierId", CAPACITY[:2]),
    ):
        originals = {r["id"]: r for r in template[table]}
        profiles = {m["id"]: m for m in s[master]}
        groups = {}
        for row in s[table]:
            base = originals.get(row["id"])
            if not base or any(row.get(k) != base.get(k) for k in ("name", "a", "b", "goods", "mode")):
                continue
            if any(row.get(k) is not None for k in keys) or row.get("used"):
                continue
            if table == "orders":
                kg, m3 = {
                    "鲜切花": (10, 0.08), "冷藏试剂": (6, 0.04), "蓝莓": (8, 0.05),
                    "电子元件": (5, 0.035), "纺织品": (7, 0.08), "普洱茶": (9, 0.06),
                }.get(row["goods"], (10, 0.07))
                row.update(kgPerBox=kg, m3PerBox=m3)
            else:
                # Original fixture equipment was specified in standard flower lots.
                row.update(maxKg=base["q"] * 10, maxM3=round(base["q"] * 0.08, 6), exact=False)
                row.pop("q", None)
            groups.setdefault(row.get(link), []).append(row)
        for key, rows in groups.items():
            if key in profiles:
                for attr in keys:
                    if len({r[attr] for r in rows}) == 1:
                        profiles[key].setdefault(attr, rows[0][attr])
    s["equipmentVersion"] = 1


def initialize(s):
    """Group existing records by their actual names. Never infer a missing weight or volume."""
    for table in ("products", "carriers"):
        s.setdefault(table, [])
    exercise_equipment(s)
    if s.get("catalogVersion"):
        return
    customers = {c["name"]: c["id"] for c in s["clients"]}
    for key, table, source, attr, dimensions, prefix in (
        ("productId", "products", "orders", "goods", CARGO, "P"),
        ("carrierId", "carriers", "resources", "name", CAPACITY, "K"),
    ):
        index = {(r["name"], r.get("clientId")): r for r in s[table]}
        used = {r["id"] for r in s[table]}
        groups = {}
        for r in s[source]:
            if r.get(key):
                continue
            pair = (r[attr], customers.get(r["name"]) if table == "products" else None)
            groups.setdefault(pair, []).append(r)
        serial = 0
        for pair, members in groups.items():
            master = index.get(pair)
            if not master:
                serial += 1
                while f"{prefix}{serial:04}" in used:
                    serial += 1
                master = dict(id=f"{prefix}{serial:04}", name=pair[0])
                if key == "productId":
                    master["clientId"] = pair[1]
                for field in (*dimensions, "cold"):
                    value = members[0].get(field)
                    if value is not None and all(m.get(field) == value for m in members):
                        master[field] = value
                s[table].append(master)
            for m in members:
                m[key] = master["id"]
    s["catalogVersion"] = 1


def generated_dimensions(s):
    """Generate reproducible cargo and equipment only in parameterized exercises."""
    import random

    rng = random.Random(s["generation"]["seed"] + 137)
    goods = {}
    for o in s["orders"]:
        if o["goods"] not in goods:
            goods[o["goods"]] = dict(
                kgPerBox=rng.choice([5, 8.5, 12, 16, 20, 25]),
                m3PerBox=rng.choice([0.035, 0.05, 0.075, 0.09, 0.12]),
                conditions=rng.choice([[], ["防潮"], ["防震"], ["禁止倒置"]]),
            )
        o.update(goods[o["goods"]])
    for r in s["resources"]:
        r.update(
            maxKg=r["q"] * rng.choice([15, 20, 25, 30]),
            maxM3=round(r["q"] * rng.choice([0.08, 0.10, 0.12, 0.15]), 6),
            capabilities=["防潮", "防震", "禁止倒置"] if rng.random() > 0.15 else ["防潮"],
        )
