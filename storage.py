"""Transactional scenario store. Business revisions are replayable, clock ticks are coalesced."""

import json
import os
import sqlite3
import zlib
from contextlib import contextmanager
from pathlib import Path

TABLES = {
    "clients": ("name",),
    "products": ("name", "clientId"),
    "carriers": ("name",),
    "orders": ("a", "b", "name", "q", "t"),
    "resources": ("a", "b", "mode", "q", "p"),
    "events": ("type", "target", "at", "status"),
}

LEDGERS = {
    "quotes": ("quotes", ("id", "order", "hour", "total")),
    "documents": ("documents", ("order", "name", "status")),
    "receipts": ("receipts", ("client", "hour", "value")),
    "past": ("past_shipments", ("id", "carrier", "day", "delay", "cost")),
}


def dump(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


class Store:
    def __init__(self, conn, pg):
        self.conn, self.pg = conn, pg

    def sql(self, statement, params=()):
        return self.conn.execute(statement.replace("?", "%s") if self.pg else statement, params)

    def many(self, table, rows):
        if rows:
            placeholders = ",".join(["%s" if self.pg else "?"] * len(rows[0]))
            with_cursor = self.conn.cursor()
            try:
                with_cursor.executemany(f"INSERT INTO {table} VALUES({placeholders})", rows)
            finally:
                with_cursor.close()

    def active(self, lock=False):
        suffix = " FOR UPDATE" if lock and self.pg else ""
        return self.sql(
            "SELECT scenario,rev FROM active_workspace WHERE singleton=1" + suffix
        ).fetchone()

    def load(self, name):
        row = self.sql(
            "SELECT sim_hour,speed,metadata FROM workspace WHERE scenario=?", (name,)
        ).fetchone()
        if not row:
            return None
        s = dict(json.loads(row[2]), scenario=name, hour=row[0], speed=row[1], plan=None, proposal=None)
        for table in TABLES:
            s[table] = [
                json.loads(body)
                for (body,) in self.sql(
                    f"SELECT body FROM {table} WHERE scenario=? ORDER BY seq", (name,)
                )
            ]
        for key, (table, _) in LEDGERS.items():
            if key not in s:
                s[key] = [
                    json.loads(body)
                    for (body,) in self.sql(
                        f"SELECT body FROM {table} WHERE scenario=? ORDER BY seq", (name,)
                    )
                ]
        for k, body in self.sql("SELECT phase,body FROM plans WHERE scenario=?", (name,)):
            s[k] = json.loads(body)
        from cargo_master import initialize

        initialize(s)
        return s

    def migrate_catalog(self):
        """Add named master records to old workspaces without activating them or rewriting past revisions."""
        for scenario, meta in self.sql("SELECT scenario,metadata FROM workspace").fetchall():
            metadata = json.loads(meta)
            if metadata.get("catalogVersion"):
                continue
            s = self.load(scenario)
            for table in ("products", "carriers"):
                self.many(
                    table,
                    [
                        (scenario, row["id"], i, *(row[k] for k in TABLES[table]), dump(row))
                        for i, row in enumerate(s[table])
                    ],
                )
            for table in ("orders", "resources"):
                for row in s[table]:
                    self.sql(
                        f"UPDATE {table} SET body=? WHERE scenario=? AND id=?",
                        (dump(row), scenario, row["id"]),
                    )
            metadata["catalogVersion"] = 1
            self.sql("UPDATE workspace SET metadata=? WHERE scenario=?", (dump(metadata), scenario))

    def save(self, s, entry=None):
        name = s["scenario"]
        metadata = {
            k: v
            for k, v in s.items()
            if k not in TABLES
            and k not in LEDGERS
            and k not in ("scenario", "hour", "speed", "rev", "plan", "proposal", "scenarios", "catalog")
        }
        self.sql(
            """INSERT INTO workspace VALUES(?,?,?,?) ON CONFLICT(scenario) DO UPDATE SET
                    sim_hour=excluded.sim_hour,speed=excluded.speed,metadata=excluded.metadata""",
            (name, s["hour"], s["speed"], dump(metadata)),
        )
        self.sql(
            """INSERT INTO active_workspace VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET
                 scenario=excluded.scenario,rev=excluded.rev""",
            (name, s["rev"]),
        )
        self.sql("DELETE FROM plans WHERE scenario=?", (name,))
        for table in reversed(TABLES):
            self.sql(f"DELETE FROM {table} WHERE scenario=?", (name,))
        for table, fields in TABLES.items():
            self.many(
                table,
                [
                    # resources.capacity is the legacy box-quota column. A physical
                    # booking has no such quota, its kg and m³ are kept in body.
                    (name, row["id"], i,
                     *(row.get(k, 0) if table == "resources" and k == "q" else row[k] for k in fields),
                     dump(row))
                    for i, row in enumerate(s[table])
                ],
            )
        for key, (table, fields) in LEDGERS.items():
            self.sql(f"DELETE FROM {table} WHERE scenario=?", (name,))
            self.many(
                table,
                [
                    (name, i, *(row[k] for k in fields), dump(row))
                    for i, row in enumerate(s.get(key, []))
                ],
            )
        for phase in ("plan", "proposal"):
            plan = s[phase]
            if plan:
                self.sql(
                    "INSERT INTO plans VALUES(?,?,?,?,?)",
                    (name, plan["id"], phase, plan["total"], dump(plan)),
                )
                self.many(
                    "allocations",
                    [
                        (name, plan["id"], part["order"], i, j, rid, part["q"], start, end)
                        for i, part in enumerate(plan["parts"])
                        for j, (rid, (start, end)) in enumerate(zip(part["legs"], part["times"]))
                    ],
                )
        if entry:
            self.sql(
                "INSERT INTO revisions VALUES(?,?,?,?,?,?,?)",
                (
                    s["rev"],
                    name,
                    s["hour"],
                    entry["action"],
                    entry["text"],
                    entry["at"],
                    zlib.compress(dump(s).encode("utf-8"), 3),
                ),
            )

    def replay(self, rev):
        row = self.sql("SELECT snapshot FROM revisions WHERE rev=?", (rev,)).fetchone()
        if not row:
            raise ValueError("找不到该版本的业务快照")
        return json.loads(zlib.decompress(row[0]))


@contextmanager
def transaction(write=False, init=False):
    url = os.getenv("TRANSIT_DATABASE_URL", "")
    if url:
        import psycopg

        conn = psycopg.connect(url)
    else:
        root = Path(os.getenv("TRANSIT_DATA", "runtime"))
        root.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(root / "transit.sqlite", timeout=35)
    try:
        if not url:
            conn.execute("PRAGMA foreign_keys=ON")
            if init:
                conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        elif not write:
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        if init:
            for statement in (
                Path(__file__).with_name("schema.sql").read_text(encoding="utf-8").split(";")
            ):
                if statement.strip():
                    conn.execute(statement)
        yield Store(conn, bool(url))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
