"""Reproducible demonstration data. All time offsets are hours since pickup."""

from collections import defaultdict
from decimal import Decimal
from datetime import date
from random import Random

import tariffs
from cargo_limits import DIMENSIONS, cargo_remaining, physical

SCENARIOS = [
    dict(id="world", name="全球联运仿真"),
    dict(id="b02", name="B02 鲜花冷链"),
    dict(id="joint", name="三单共享运力"),
    dict(id="network", name="多路径改线"),
    dict(id="corridor", name="长三角分段联运"),
    dict(id="fleet", name="120 单运力池"),
    dict(id="mixed", name="综合联运"),
    dict(id="generated", name="参数生成仿真"),
    dict(id="acceptance", name="业务验收"),
    dict(id="custom", name="自主导入"),
]

# Approximate city centres. The network is schematic, not measured GPS data.
CITIES = {
    "昆明": [102.71, 25.04],
    "成都": [104.07, 30.67],
    "重庆": [106.55, 29.56],
    "西安": [108.94, 34.34],
    "郑州": [113.63, 34.75],
    "武汉": [114.30, 30.59],
    "广州": [113.26, 23.13],
    "上海": [121.47, 31.23],
    "苏州": [120.59, 31.30],
    "嘉兴": [120.76, 30.75],
    "杭州": [120.16, 30.27],
    "兰州": [103.83, 36.06],
    "深圳": [114.06, 22.54],
    "宁波": [121.55, 29.87],
    "天津": [117.20, 39.12],
    "乌鲁木齐": [87.62, 43.83],
    "阿拉山口": [82.57, 45.17],
    "霍尔果斯": [80.42, 44.21],
    "满洲里": [117.38, 49.60],
    "磨憨": [101.67, 21.19],
    "凭祥": [106.76, 22.11],
    "阿拉木图": [76.93, 43.24],
    "阿斯塔纳": [71.43, 51.17],
    "莫斯科": [37.62, 55.75],
    "喀山": [49.12, 55.79],
    "新西伯利亚": [82.92, 55.03],
    "叶卡捷琳堡": [60.6, 56.84],
    "华沙": [21.01, 52.23],
    "杜伊斯堡": [6.76, 51.43],
    "汉堡": [9.99, 53.55],
    "鹿特丹": [4.48, 51.92],
    "万象": [102.63, 17.97],
    "曼谷": [100.5, 13.75],
    "河内": [105.84, 21.03],
    "胡志明市": [106.7, 10.82],
    "新加坡": [103.82, 1.35],
    "巴生港": [101.40, 3.0],
    "迪拜": [55.27, 25.20],
    "伊斯坦布尔": [28.98, 41.01],
    "科伦坡": [79.86, 6.93],
    "塞得港": [32.30, 31.27],
    "吉布提": [43.15, 11.59],
}


def locate(s):
    for row in s["orders"] + s["resources"]:
        for node in (row["a"], row["b"]):
            for city, point in CITIES.items():
                if node.startswith(city):
                    s["locations"].setdefault(node, point)
                    break


def client(name, idx, address=""):
    return dict(
        id=idx,
        name=name,
        addr=address,
        num=0,
        amount=0,
        due=0,
        paid=0,
        date="",
        limit=100000,
        level="自动",
        receipts=[],
    )


def official():
    """Create the B02 cold-chain exercise from its lane and tariff assumptions."""
    start, end = "昆明花仓", "莫斯科收货仓"
    dock, rail, hub = "昆明站待装区", "昆明站已装车", "莫斯科货站"
    order = dict(
        id="B01", name="昆明花商", a=start, b=end, q=80, t=11, cold=True,
        goods="鲜切花", split=False, merge=False,
        source=f"从{start}发运 80 箱鲜切花至{end}，全程冷藏，交期 11 天，费用优先。",
    )
    services = []
    lanes = [
        ("直送车队", start, end, "公路", 8, 72000),
        ("铁路运输方", rail, hub, "铁路", 7, 38000),
        ("昆明提货车队", start, dock, "公路", 1, 8000),
        ("莫斯科配送车队", hub, end, "公路", 1, 4000),
        ("车站装卸方", dock, rail, "装卸", 1, 6000),
    ]
    for i, (name, a, b, mode, days, fee) in enumerate(lanes, 1):
        msg = f"{a}至{b}，{mode}，冷藏，{days} 天，整批 {fee:,} 元。"
        if mode == "铁路":
            msg += "提交装箱单后确认舱位。"
        services.append(dict(
            id=f"BR{i}", name=name, a=a, b=b, source=msg, t=days, p=fee,
            q=order["q"], cold=True, mode=mode, used=0, pending=mode == "铁路",
            type="临时采购", exact=True, share=False, unit=False,
        ))
    return dict(
        orders=[order], resources=services, clients=[client(order["name"], "BC1", end)],
        officialMessages=[
            order["source"], *(r["source"] for r in services),
            "装箱单已核实，铁路方确认冷藏舱位可容纳这批货。",
            "客户将交期提前至提货后第九天，请重新核算可行路线和运费。",
        ],
    )


def fleet():
    """Generate an independent synthetic pool on demand. No customer exports are read."""
    rng = Random(1102)
    origins = ["昆明", "重庆", "成都", "西安", "郑州", "武汉", "广州", "上海"]
    ends = ["莫斯科", "喀山", "叶卡捷琳堡", "新西伯利亚", "阿拉木图", "阿斯塔纳"]
    goods = ["鲜切花", "蓝莓", "普洱茶", "纺织品"]
    clients, orders, resources = [], [], []
    for city in origins:
        for category in goods:
            n = len(clients) + 1
            clients.append(client(f"示例客户{n:02d} · {city}{category}", f"C{n}", city))

    def service(a, b, mode, days, price, capacity, *, day=None, cold=True, fixed=False, pending=False):
        serial = len(resources) + 1
        resources.append(dict(
            id=f"S{serial}", name=f"示例承运商 · {mode}{serial % 9 + 1:02d}",
            a=a, b=b, mode=mode, t=days, p=price, unit=not fixed, cold=cold,
            maxKg=capacity, maxM3=round(capacity * 0.008, 3), used=0, exact=False,
            share=day is not None, depart=day, pending=pending, type="长期协议",
            source="运力池仿真 · 本地生成班次",
        ))

    rail, west, north, hub = "兰州枢纽", "乌鲁木齐枢纽", "满洲里枢纽", "莫斯科分拨中心"
    for i, city in enumerate(origins):
        a = city + "仓"
        service(a, rail, "公路", 2 if i < 2 else rng.randint(1, 4), 95, 1600)
        service(a, west, "公路", rng.randint(3, 5), 230, 1150)
        service(a, north, "铁路", rng.randint(3, 4), 245, 1700, cold=False)
        for dest in ends:
            service(a, dest + "仓", "公路", 8, 920, 1200, day=0)
            service(a, dest + "仓", "航空", 3, 1520, 850, day=0, pending=rng.random() < 0.15)
    for day, price in ((2, 39000), (5, 37000)):
        service(rail, hub, "铁路", 5, price, 1200, day=day, fixed=True)
    for dest in ends:
        service(hub, dest + "仓", "公路", 1, 65, 1800)
        service(west, dest + "仓", "铁路", 4, 420, 1400, day=4)
        service(north, dest + "仓", "铁路", 4, 245, 1400, day=5, cold=False)

    for i in range(120):
        customer = rng.randrange(len(clients))
        city, category = divmod(customer, len(goods))
        orders.append(dict(
            id=f"T{i+1}", name=clients[customer]["name"], goods=goods[category],
            a=origins[city] + "仓", b=rng.choice(ends) + "仓",
            t=rng.randint(3, 14), q=rng.randrange(15, 156, 5), cold=category < 2,
            merge=True, split=rng.choice((True, False)), source="运力池仿真 · 本地生成订单",
        ))
    return dict(clients=clients, orders=orders, resources=resources)


def joint():
    orders = []
    clients = []
    resources = []
    for i, (name, q, t) in enumerate([("云岭花业", 100, 11), ("春城花卉", 60, 9), ("花间集", 40, 11)]):
        orders.append(
            dict(
                id="J" + str(i + 1),
                name=name,
                q=q,
                t=t,
                a="昆明花仓",
                b="莫斯科收货仓",
                goods="鲜切花",
                merge=True,
                split=i == 0,
                cold=True,
                source="自建合单模拟订单",
            )
        )
        clients.append(
            dict(
                client(name, "JC" + str(i + 1), "莫斯科收货仓"),
                num=[40, 20, 35][i],
                amount=300000,
                due=20000,
                paid=15000,
            )
        )
    for i, (name, mode, q, t, p) in enumerate(
        [("冷藏公路", "公路", 80, 8, 72000), ("冷藏铁路联运", "铁路", 120, 10, 84000)]
    ):
        resources.append(
            dict(
                id="JR" + str(i + 1),
                name=name,
                mode=mode,
                q=q,
                t=t,
                p=p,
                a="昆明花仓",
                b="莫斯科收货仓",
                depart=0,
                share=True,
                exact=False,
                unit=False,
                pending=False,
                cold=True,
                used=0,
                type="临时采购",
                source="自建整车包价，同规格鲜切花允许合运",
            )
        )
    return dict(orders=orders, clients=clients, resources=resources)


def network():
    base = official()
    o = base["orders"][0]
    o.update(id="N01", source="多路径仿真 · 可尝试改期至 7 天、改量至 100 箱或送到莫斯科北仓。")
    rs = base["resources"]
    for i, r in enumerate(rs, 1):
        r.update(id=f"NR{i}", pending=False, source="团队仿真 · 已确认整批冷藏服务")
    for name, a, b, t, p, mode in [
        ("西南铁路", o["a"], "西安枢纽", 2, 180, "铁路"),
        ("西北班列", "西安枢纽", "乌鲁木齐站", 2, 155, "铁路"),
        ("西域冷运", "乌鲁木齐站", "阿拉木图站", 1, 135, "公路"),
        ("中亚班列", "阿拉木图站", "莫斯科货站", 4, 285, "铁路"),
        ("北线快运", "西安枢纽", "新西伯利亚站", 4, 350, "铁路"),
        ("西伯利亚铁路", "新西伯利亚站", "莫斯科货站", 3, 260, "铁路"),
        ("川陕接驳", "成都枢纽", "西安枢纽", 1, 65, "公路"),
        ("昆明机场接驳", o["a"], "昆明机场", 1, 90, "公路"),
        ("直飞冷运", "昆明机场", "莫斯科机场", 2, 990, "航空"),
        ("成都空运专线", "成都枢纽", "莫斯科机场", 3, 720, "航空"),
        ("云川冷运", o["a"], "成都枢纽", 2, 150, "公路"),
        ("中欧加急班列", "成都枢纽", "莫斯科货站", 6, 540, "铁路"),
        ("机场配送", "莫斯科机场", o["b"], 1, 75, "公路"),
        ("市内转仓", "莫斯科货站", "莫斯科北仓", 1, 65, "公路"),
        ("北仓配送", "莫斯科机场", "莫斯科北仓", 1, 80, "公路"),
    ]:
        rs.append(
            dict(
                rs[0],
                id="NR" + str(len(rs) + 1),
                name=name,
                a=a,
                b=b,
                t=t,
                p=p,
                mode=mode,
                q=140,
                unit=True,
                exact=False,
                source="团队仿真 · 含交接的冷链按箱报价",
            )
        )
    del base["officialMessages"]
    return base


def world():
    rng = Random(20261229)
    clients, orders, resources = [], [], []
    names = [
        "云岭花业",
        "春城冷运",
        "滇南果业",
        "天府医贸",
        "云间茶业",
        "海桥精密",
        "云锦纺织",
        "澜沧商贸",
        "西南生鲜",
        "嘉禾食品",
        "拓远机电",
        "东岸国际",
    ]
    goods = [
        "鲜切花",
        "鲜切花",
        "蓝莓",
        "冷藏试剂",
        "普洱茶",
        "电子元件",
        "纺织品",
        "咖啡豆",
        "鲜果",
        "冷冻食品",
        "机电配件",
        "日用品",
    ]
    for i, name in enumerate(names):
        c = client(name, f"WC{i + 1:02d}")
        n = rng.randrange(5, 70)
        c.update(
            num=n,
            amount=n * 17300,
            limit=380000,
            due=153000,
            paid=114000,
            date="2027-03-31",
            level=["A", "B", "B", "A", "C", "A", "B", "N", "A", "B", "B", "N"][i],
        )
        clients.append(c)

    def leg(a, b, mode, t, p, q, depart=None, cold=True, fixed=False):
        k = len(resources) + 1
        vendor = rng.choice(
            {
                "公路": ["云际冷运", "远恒车队", "北陆快线"],
                "铁路": ["陇原班列", "欧亚铁路", "澜湄联运"],
                "海运": ["蓝湾航运", "海桥国际"],
                "航空": ["星航货运", "银翼航空"],
            }[mode]
        )
        resources.append(
            dict(
                id=f"W{k:03d}",
                name=vendor,
                mode=mode,
                a=a,
                b=b,
                t=t,
                p=p,
                q=q,
                depart=depart,
                cold=cold,
                share=depart is not None,
                unit=not fixed,
                used=0,
                pending=False,
                exact=False,
                type=rng.choice(["自有", "长期协议", "临时采购"]),
                source="团队仿真 · " + vendor + " " + a + "至" + b + "，含本段交接及等候费用。",
            )
        )

    def order(i, a, b, q, t):
        clients[i]["addr"] = b
        orders.append(
            dict(
                id=f"G{len(orders) + 1:03d}",
                name=names[i],
                goods=goods[i],
                cold=i in [0, 1, 2, 3, 8, 9],
                q=q,
                t=t,
                a=a,
                b=b,
                merge=True,
                split=i % 3 != 1,
                source="团队仿真 · " + names[i] + "委托运输" + str(q) + "箱" + goods[i],
            )
        )

    # Shared trunk departures. Fixed-charge and per-box quotes coexist.
    leg("昆明冷链仓", "兰州站", "公路", 2, 110, 160, 0)
    leg("成都集运仓", "兰州站", "公路", 1, 85, 160, 0)
    leg("重庆集运仓", "兰州站", "公路", 2, 95, 170, 0)
    leg("兰州站", "霍尔果斯口岸", "铁路", 2, 14500, 180, 2, True, True)
    leg("霍尔果斯口岸", "阿拉木图中心", "铁路", 1, 80, 180, 4)
    leg("阿拉木图中心", "莫斯科仓", "铁路", 4, 205, 180, 5)
    leg("阿拉木图中心", "阿斯塔纳仓", "公路", 2, 145, 170, 5)
    leg("兰州站", "阿拉山口口岸", "铁路", 3, 165, 190, 2)
    leg("阿拉山口口岸", "阿拉木图中心", "公路", 1, 115, 190, 5)
    leg("阿拉木图中心", "莫斯科仓", "公路", 4, 380, 170, 6)
    leg("兰州站", "莫斯科仓", "航空", 2, 950, 170, 3)
    leg("兰州站", "阿斯塔纳仓", "航空", 2, 770, 120, 3)
    leg("莫斯科仓", "喀山仓", "公路", 1, 110, 160, 10)
    for i, (a, b) in enumerate(
        [("昆明冷链仓", "莫斯科仓"), ("成都集运仓", "喀山仓"), ("重庆集运仓", "阿斯塔纳仓")]
    ):
        leg(a, b, "公路", 9, 920, 140, 1)
        leg(a, b, "航空", 3, 1350, 90, 0)
        order(i % 2, a, b, 50 + i * 5, 11)
        order(3, a, b, 20 + i * 5, 4)

    def chain(a, mid, b, modes, days, prices, i, q, limit, start=0, cold=True):
        nodes = [a] + mid + [b]
        elapsed = start
        for k, mode in enumerate(modes):
            leg(nodes[k], nodes[k + 1], mode, days[k], prices[k], max(120, q + 15), elapsed, cold)
            elapsed += days[k]
        leg(a, b, "航空", 3, sum(prices) + 675, 90, start + 1, True)
        order(i, a, b, q, limit)

    chain(
        "上海集运仓",
        ["西安中转站", "乌鲁木齐站", "阿拉山口口岸", "华沙站"],
        "杜伊斯堡仓",
        ["铁路"] * 4 + ["公路"],
        [2, 3, 1, 7, 2],
        [100, 125, 60, 300, 140],
        5,
        82,
        17,
    )
    chain(
        "武汉仓储中心",
        ["满洲里口岸", "新西伯利亚站"],
        "叶卡捷琳堡仓",
        ["铁路"] * 3,
        [4, 4, 2],
        [145, 240, 105],
        6,
        95,
        12,
        cold=False,
    )
    chain(
        "昆明冷链仓",
        ["磨憨口岸", "万象站"],
        "曼谷仓",
        ["铁路", "铁路", "公路"],
        [1, 1, 1],
        [90, 115, 75],
        2,
        76,
        5,
    )
    chain(
        "广州仓配中心",
        ["凭祥口岸", "河内站"],
        "胡志明市仓",
        ["公路", "公路", "铁路"],
        [1, 1, 2],
        [65, 70, 110],
        8,
        85,
        6,
    )
    chain(
        "深圳出口仓",
        ["新加坡港", "巴生港"],
        "迪拜港",
        ["海运"] * 3,
        [4, 1, 7],
        [95, 50, 110],
        10,
        120,
        16,
        cold=False,
    )
    chain(
        "宁波港",
        ["新加坡港", "科伦坡港", "吉布提港", "塞得港"],
        "鹿特丹港",
        ["海运"] * 5,
        [5, 4, 5, 4, 9],
        [95, 65, 80, 70, 155],
        7,
        100,
        31,
    )
    chain(
        "上海港",
        ["新加坡港", "科伦坡港", "吉布提港", "塞得港"],
        "汉堡港",
        ["海运"] * 5,
        [6, 5, 4, 4, 10],
        [100, 70, 70, 85, 165],
        11,
        160,
        33,
        cold=False,
    )
    chain(
        "西安国际仓",
        ["阿拉木图中心", "伊斯坦布尔站"],
        "华沙站",
        ["铁路"] * 3,
        [5, 6, 4],
        [255, 290, 190],
        4,
        110,
        18,
        start=1,
    )
    chain("成都集运仓", ["迪拜空港"], "汉堡机场", ["航空"] * 2, [1, 1], [640, 510], 3, 35, 4)
    for k, (a, b) in enumerate(
        [
            ("重庆集运仓", "新加坡港"),
            ("成都集运仓", "华沙站"),
            ("昆明冷链仓", "万象站"),
            ("上海集运仓", "莫斯科仓"),
            ("广州仓配中心", "曼谷仓"),
            ("深圳出口仓", "鹿特丹港"),
            ("西安国际仓", "喀山仓"),
            ("武汉仓储中心", "阿拉木图中心"),
            ("宁波港", "胡志明市仓"),
        ]
    ):
        first = k % 3 + 1
        leg(a, b, "航空", 2, 1130, 100, first)
        leg(a, b, "铁路" if k not in [0, 5, 8] else "海运", 8, 435, 140, first)
        leg(a, b, "航空", 3, 1450, 70, first + 1)
        order([9, 5, 1, 2, 8, 10, 6, 4, 11][k], a, b, 35 + k * 6, 5 if k % 2 else 13)
    # Declared but unconfirmed capacity and an urgent unserved shipment.
    leg("昆明冷链仓", "汉堡机场", "航空", 2, 1620, 90, 1)
    resources[-1]["pending"] = True
    order(0, "昆明冷链仓", "汉堡机场", 68, 4)
    # Late connecting sailings survive a missed hub handoff. They cost more
    # than the through booking but make recovery a real decision.
    leg("新加坡港", "迪拜港", "海运", 8, 240, 140, 6, False)
    leg("新加坡港", "鹿特丹港", "海运", 23, 510, 150, 7)
    leg("新加坡港", "汉堡港", "海运", 24, 525, 185, 8, False)
    return dict(orders=orders, resources=resources, clients=clients)


def past_shipments(s, seed):
    """Build samples on the actual simulated lanes, then derive reliability from those samples."""
    rng = Random(seed + 4021)
    rows = []
    orders = s["orders"]
    for r in s["resources"]:
        if not orders:
            break
        size = rng.randint(2, 5)
        success = 0
        for i in range(size):
            customer = rng.choice(orders)
            delay = rng.choice([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 3])
            success += delay == 0
            quantity = rng.randint(1, max(1, r["q"]))
            days = r["t"] + delay
            cost = round(tariffs.charge(r, quantity, days * 24) * rng.uniform(0.91, 1.12))
            rows.append(
                dict(
                    id=f"H{len(rows) + 1:04d}",
                    day=-rng.randint(days + 1, days + 180),
                    name=customer["name"],
                    goods=customer["goods"] if r["cold"] or not customer["cold"] else "普洱茶",
                    a=r["a"],
                    b=r["b"],
                    q=quantity,
                    t=r["t"],
                    actual=days,
                    days=days,
                    delay=delay,
                    cost=cost,
                    legs=[r["id"]],
                    mode=r["mode"],
                    carrier=r["name"],
                )
            )
        r.update(historyCount=size, onTime=round(success * 100 / size, 1))
    s["past"] = sorted(rows, key=lambda x: -x["day"])


def generate(seed_value=20261229, count=60, price_factor=1, capacity_factor=1):
    rng = Random(seed_value)
    s = seed("custom")
    s.pop("referenceDate", None)
    s.update(world())
    s["scenario"] = "generated"
    s["generation"] = dict(
        seed=seed_value, count=count, priceFactor=price_factor, capacityFactor=capacity_factor
    )
    templates = s["orders"][:-1]
    # Service quotes and demands use independent draws. The two factors therefore
    # support paired experiments under the same seed.
    for r in s["resources"]:
        r["p"] = max(1, round(r["p"] * price_factor * rng.uniform(0.87, 1.15)))
        if r["mode"] == "公路" and r["t"] > 0:
            # Use a full truck of the scenario's reference cargo to generate the daily rate.
            # Only new parameterized scenarios do this. Imported and approved tariffs are untouched.
            nominal = tariffs.charge(r, r["q"], r["t"] * 24)
            r.update(
                billing="vehicle_day", unit=False, p=max(1, round(nominal / tariffs.days(r["t"] * 24)))
            )
        r["q"] = max(1, round(r["q"] * capacity_factor * rng.uniform(0.80, 1.20)))
        r["source"] = "参数生成 · " + r["name"] + " 模拟报价"
    batch = []
    for i in range(count):
        if i % len(templates) == 0:
            sample = templates.copy()
            rng.shuffle(sample)
        t = sample.pop()
        o = dict(
            t,
            id=f"F{i + 1:03d}",
            q=rng.choice(range(15, 115, 5)),
            t=max(1, t["t"] + rng.choice([-2, -1, 0, 0, 1, 2, 3])),
            merge=rng.random() < 0.9,
            split=rng.random() < 0.54,
            source="参数生成 · 询价",
        )
        batch.append(o)
        if i >= len(templates) and rng.random() < 0.67:
            # Extra departures prevent identical routes becoming a single
            # unconstrained, perpetually available vehicle.
            direct = next(r for r in s["resources"] if r["a"] == o["a"] and r["b"] == o["b"])
            s["resources"].append(
                dict(
                    direct,
                    id=f"X{i + 1:03d}",
                    depart=rng.randrange(3),
                    p=max(1, round(direct["p"] * rng.uniform(0.92, 1.16))),
                    pending=rng.random() < 0.08,
                )
            )
    s["orders"] = batch
    locate(s)
    past_shipments(s, seed_value)
    return s


def corridor():
    """A single through shipment with interchangeable services between transfer points."""
    customer = client("苏城精仪", "SZ-C", "杭州")
    spec = dict(kgPerBox=25, m3PerBox=0.08, conditions=["防震"], cold=False)
    customer.update(spec)
    order = dict(
        id="SZ01",
        name=customer["name"],
        goods="精密仪表",
        a="苏州",
        b="杭州",
        q=40,
        t=1,
        split=False,
        merge=False,
        **spec,
        source="苏州提货，上海集运，嘉兴分拨后送杭州。精密仪表 40 箱，全程防震，24 小时内交货。",
    )
    nodes = ("苏州", "上海", "嘉兴", "杭州")
    resources, carriers, past = [], [], []

    def offer(
        segment,
        rid,
        carrier,
        hours,
        rate,
        *,
        rail=False,
        capacity=2000,
        shock=True,
        pending=False,
        delays=None,
    ):
        a, b = nodes[segment : segment + 2]
        mode = "铁路" if rail else "公路"
        equipment = dict(maxKg=capacity, maxM3=8, capabilities=["防震"] if shock else [], cold=False)
        profile = dict(id="K-" + rid, name=carrier, **equipment)
        if not rail:
            profile["dailyRate"] = rate
        carriers.append(profile)
        row = dict(
            id=rid,
            name=carrier,
            carrierId=profile["id"],
            a=a,
            b=b,
            mode=mode,
            t=round(hours / 24, 6),
            p=rate,
            q=60,
            used=0,
            pending=pending,
            billing="batch" if rail else "vehicle_day",
            unit=False,
            share=False,
            exact=False,
            type="长期协议",
            **equipment,
            source=f"{a}至{b}，{mode}运输含交接共 {hours} 小时，{rate} 元/"
            + ("批" if rail else "车·天"),
        )
        resources.append(row)
        if delays is None:
            return
        # Only the seven open, compatible services carry matching history in this fixture.
        for i in range(8):
            delay = int(i in delays)
            past.append(
                dict(
                    id=f"H-{rid}-{i + 1:02d}",
                    day=-4 - 7 * i,
                    name=order["name"],
                    goods=order["goods"],
                    a=a,
                    b=b,
                    q=order["q"],
                    t=row["t"],
                    actual=row["t"] + delay,
                    days=row["t"] + delay,
                    delay=delay,
                    cost=tariffs.charge(row, order["q"], hours + 24 * delay),
                    legs=[rid],
                    mode=mode,
                    carrier=carrier,
                )
            )
        row.update(historyCount=8, onTime=100 * (8 - len(delays)) / 8)

    offer(0, "SH1", "苏沪专线", 4, 680, delays={5})
    offer(0, "SH2", "姑苏快运", 2, 880, delays=set())
    offer(1, "HJ1", "沪嘉铁运", 12, 420, rail=True, delays={0, 3, 6})
    offer(1, "HJ2", "申嘉物流", 5, 750, delays={2})
    offer(1, "HJ3", "禾城快运", 3, 980, delays=set())
    offer(1, "HJ4", "沪嘉轻运", 3, 320, capacity=800)
    offer(1, "HJ5", "南湖普运", 4, 350, shock=False)
    offer(1, "HJ6", "沪嘉慢线", 22, 360, rail=True)
    offer(1, "HJ7", "申禾联运", 4, 390, pending=True)
    offer(2, "JH1", "嘉杭专线", 4, 620, delays=set())
    offer(2, "JH2", "钱塘快运", 2, 850, delays=set())

    events = []
    for rid, day, kind, note in (
        ("HJ1", -4, "铁路中断", "沪嘉铁运因线路抢修停运一天，已恢复接货。"),
        ("HJ2", -18, "道路封闭", "申嘉物流因道路封闭延后发车，次日恢复。"),
    ):
        events.append(
            dict(
                id="E-" + rid,
                type="traffic",
                target=rid,
                name="交通异常",
                kind=kind,
                value=24,
                at=day * 24,
                duration=24,
                end=(day + 1) * 24,
                resolvedAt=(day + 1) * 24,
                status="resolved",
                affected=[],
                impacted=[],
                resources=[rid],
                note=note,
                destination="",
            )
        )
    return dict(
        orders=[order],
        clients=[customer],
        resources=resources,
        carriers=carriers,
        events=events,
        past=sorted(past, key=lambda x: x["day"], reverse=True),
    )


def seed(scenario):
    if scenario not in {x["id"] for x in SCENARIOS}:
        raise ValueError("未知场景")
    if scenario == "generated":
        return generate()
    s = dict(
        scenario=scenario,
        hour=0,
        speed=0,
        orders=[],
        resources=[],
        clients=[],
        locations={},
        events=[],
        history=[],
        past=[],
        plan=None,
        proposal=None,
    )
    if scenario in ("custom", "acceptance"):
        s["referenceDate"] = date.today().isoformat()
    if scenario == "joint":
        s.update(joint())
    if scenario == "network":
        s.update(network())
    if scenario == "corridor":
        s.update(corridor())
    if scenario in ("world", "mixed"):
        s.update(world())
        past_shipments(s, 20261229)
    if scenario in ("fleet", "mixed"):
        data = fleet()
        for key in ("orders", "resources", "clients"):
            s[key].extend(data[key])
    if scenario in ("b02", "mixed"):
        data = official()
        for key in ("orders", "resources", "clients"):
            s[key].extend(data[key])
        s["officialMessages"] = data["officialMessages"]
    locate(s)
    return s


def event_type(key, name, scope, description, kinds, label, value, duration, low=1, high=9999):
    options = kinds.split("/")
    fields = [
        dict(key="kind", label="具体情况", type="select", default=options[0], options=options),
        dict(key="value", label=label, type="number", default=value, min=low, max=high),
    ]
    if key == "demand":
        fields.append(dict(key="destination", label="新收货节点（改址时填写）", type="text", default=""))
    return dict(
        id=key, name=name, scope=scope, description=description, fields=fields, duration=duration
    )


CATALOG = [
    event_type(
        "weather",
        "气象灾害",
        "location",
        "受影响节点到发服务增加运输时间。",
        "暴雪/大雾/暴雨/高温/台风",
        "每段延误（小时）",
        18,
        48,
    ),
    event_type(
        "traffic",
        "交通异常",
        "resource",
        "封闭、中断、停航会停止新发运，拥堵会增加在途时间。",
        "道路封闭/铁路中断/机场停航/港口拥堵",
        "拥堵延误（小时）",
        12,
        36,
    ),
    event_type(
        "customs",
        "口岸通关",
        "location",
        "关闭影响进出通道，查验与清关延误仅增加到达侧耗时。",
        "口岸关闭/查验/清关延误",
        "查验或清关延误（小时）",
        24,
        72,
    ),
    event_type(
        "capacity",
        "运力异常",
        "resource",
        "取消或故障暂停新发运。舱位缩减按比例同步降低可用载重与容积。",
        "舱位缩减/班次取消/设备故障",
        "缩减比例（%）",
        40,
        48,
        1,
        100,
    ),
    event_type(
        "cold",
        "冷链异常",
        "resource",
        "温控异常移除冷藏保障。冷库不足按比例减少可用载重和容积。",
        "制冷故障/温度超标/冷库容量不足",
        "超标温差（℃）或短缺比例（%）",
        8,
        24,
    ),
    event_type(
        "market",
        "市场波动",
        "mode",
        "同一运输方式的后续报价按百分比调整，负值表示降价。",
        "燃油波动/运价调整/汇率波动",
        "价格变化（%）",
        15,
        96,
        -95,
        500,
    ),
    event_type(
        "demand",
        "客户需求",
        "order",
        "加急填写新期限（相对 D+0），增减量填写箱数变化。",
        "加急/增量/减量/改址/取消",
        "新期限（天）或变化箱数",
        9,
        0,
    ),
    event_type(
        "document",
        "单证异常",
        "order",
        "缺件或到期暂停安排，查验会推迟最早可发货时间。",
        "缺件/单证查验/单证到期",
        "查验延误（小时）",
        24,
        48,
    ),
    event_type(
        "supplier",
        "供应商异常",
        "resource",
        "作用于所选服务的同名承运商全部服务。",
        "违约/涨价/拒单",
        "涨价比例（%）",
        25,
        48,
        1,
        500,
    ),
    event_type(
        "competition",
        "订单竞争",
        "resource",
        "紧急插单生成同起终点的 A 级委托。抢舱按比例减少可用载重和容积。",
        "紧急插单/抢舱",
        "插单箱数或占用比例（%）",
        30,
        48,
    ),
]
TYPES = {x["id"]: x for x in CATALOG}


def project(s):
    """Apply all active overlays from an untouched base. Recovery is order-independent."""
    rs = {r["id"]: r for r in s["resources"]}
    os = {o["id"]: o for o in s["orders"]}
    for r in rs.values():
        r.update(affected=[], closed=False, load=0, baseP=r["p"], baseT=r["t"])
        if physical(r):
            # Historical bookings can still contain obsolete box ceilings.
            r.pop("q", None)
            r.update(used=0, exact=False, _capacityFactor=1)
        else:
            r["baseQ"] = r["q"]
    for o in os.values():
        o.update(affected=[], baseQ=o["q"], baseT=o["t"])
    for d in s.get("documents", []):
        if d["order"] in os and d["status"] in ("异常", "过期"):
            os[d["order"]]["hold"] = d["name"] + d["status"]
    legs = defaultdict(set)
    for part in (s.get("plan") or {}).get("parts", []):
        observation = part.get("tracking")
        for j, (rid, (_, end)) in enumerate(zip(part["legs"], part["times"])):
            if rid in rs:
                rs[rid]["load"] += part["q"]
            if observation:
                completed = observation["started"] - int(observation["stage"] in ("departed", "moving"))
                if j >= completed:
                    legs[rid].add(part["order"])
                if j < observation["started"] and rid in rs:
                    rs[rid]["dispatched"] = True
            elif end > s["hour"]:
                legs[rid].add(part["order"])
    for event in sorted(s["events"], key=lambda e: e["at"]):
        if event["status"] != "active":
            continue
        key, target, kind, n = (event[k] for k in ("type", "target", "kind", "value"))
        if event.get("trackedOrder"):
            # The ETA already accounts for this shipment-specific delay. No extra penalty.
            oid = event["trackedOrder"]
            event.update(resources=[target], affected=[oid] if oid in os else [])
            if oid in os:
                os[oid]["affected"].append(event["id"])
            continue
        scope = TYPES[key]["scope"]
        affected, services = set(), []
        if scope == "order" and target in os:
            affected.add(target)
            o = os[target]
            if key == "demand":
                if kind == "加急":
                    o["t"] = n
                elif kind == "增量":
                    o["q"] += n
                elif kind == "减量":
                    o["q"] = max(1, o["q"] - n)
                elif kind == "改址":
                    o["b"] = event["destination"]
                else:
                    o["cancel"] = True
            elif kind == "单证查验":
                o["readyAt"] = max(o.get("readyAt", 0), event["at"] + n)
            else:
                o["hold"] = kind
        for rid, r in rs.items():
            hit = (
                (scope == "location" and target in (r["a"], r["b"]))
                or (scope == "mode" and target == r["mode"])
                or (scope == "resource" and rid == target)
            )
            if key == "supplier" and target in rs:
                hit = r["name"] == rs[target]["name"]
            if not hit or (key == "customs" and kind != "口岸关闭" and target != r["b"]):
                continue
            services.append(rid)
            r["affected"].append(event["id"])
            affected.update(legs[rid])
            if key == "weather" or kind in ("港口拥堵", "查验", "清关延误"):
                r["t"] = round(r["t"] + n / 24, 6)
            elif physical(r) and kind in ("舱位缩减", "抢舱", "冷库容量不足"):
                factor = Decimal(str(r["_capacityFactor"])) * max(0, 100 - n) / 100
                r["_capacityFactor"] = float(factor)
            elif kind == "舱位缩减":
                r["q"] = int(r["q"] * (100 - n) // 100)
            elif kind in ("抢舱", "冷库容量不足"):
                r["q"] = max(0, r["q"] - n)
            elif key == "cold":
                r["cold"] = False
                if kind == "温度超标":
                    r["temperatureExcess"] = n
            elif key == "market" or kind == "涨价":
                r["p"] = min(10000000, round(r["p"] * (100 + n) / 100))
            elif kind == "紧急插单":
                affected.add(event["rushId"])
            else:
                r["closed"] = True
        event["affected"] = sorted(affected)
        event["resources"] = services
        for oid in affected:
            if oid in os:
                os[oid]["affected"].append(event["id"])
    for r in rs.values():
        if physical(r):
            for _, limit, _, scale, *_ in DIMENSIONS:
                amount = cargo_remaining(r, limit)
                r["available" + limit[3:]] = None if amount is None else amount / scale
    return s
