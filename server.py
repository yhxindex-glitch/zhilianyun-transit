"""Local logistics console. Serve only the compiled UI, never the data directory."""

from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
import logging
import os
import secrets
import hashlib
import sqlite3
import threading
import time
from urllib.parse import urlparse
from fastapi import FastAPI, Request, HTTPException, Response
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.trustedhost import TrustedHostMiddleware
import uvicorn
from pydantic import BaseModel, ConfigDict, Field
from typing import Literal
import business
import core
import ai_backend
import ai_intake
import agent_service
import batch_import
import route_planning
import risk_sandbox
import route_risk
import conversation_store

ROOT = Path(__file__).resolve().parent
SESSION = "transit_session"


@contextmanager
def accounts():
    root = Path(os.getenv("TRANSIT_DATA", "runtime"))
    root.mkdir(exist_ok=True, parents=True)
    c = sqlite3.connect(root / "users.sqlite", timeout=10)
    try:
        with c:
            yield c
    finally:
        c.close()


def init_auth():
    with accounts() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, role TEXT NOT NULL, salt BLOB, hash BLOB);
        CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, name TEXT, expiry INTEGER);
        CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, name TEXT, action TEXT, rev INTEGER, timestamp TEXT DEFAULT CURRENT_TIMESTAMP);
        """)
        c.execute("DELETE FROM sessions WHERE expiry < ?", (time.time(),))


def clock(stop):
    while not stop.wait(1):
        try:
            core.tick()
        except Exception:
            logging.exception("仿真时钟推进失败")
            stop.wait(5)


@asynccontextmanager
async def life(app):
    init_auth()
    core.init()
    stop = threading.Event()
    worker = threading.Thread(target=clock, args=(stop,), daemon=True)
    worker.start()
    yield
    stop.set()
    worker.join(4)


app = FastAPI(lifespan=life, docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(ai_backend.router)
app.include_router(conversation_store.router)
app.include_router(ai_intake.router)
app.include_router(route_planning.router)
app.include_router(route_risk.router)


def identity(request):
    with accounts() as c:
        if not c.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            if request.client and request.client.host in ("127.0.0.1", "::1", "testclient"):
                return dict(role="admin", name="本机管理员", local=True)
            return None
        r = c.execute(
            "SELECT u.name,u.role FROM sessions s JOIN users u ON u.name=s.name WHERE token=? AND expiry>?",
            (request.cookies.get(SESSION), time.time()),
        ).fetchone()
        if r:
            return dict(zip(("name", "role"), r))


@app.middleware("http")
async def access(request: Request, call_next):
    path = request.url.path.rstrip("/")
    if path.startswith("/api/"):
        length = request.headers.get("content-length", "0")
        if not length.isdigit() or int(length) > 5000000:
            return JSONResponse({"detail": "文件过大，请控制在 5 MB 以内"}, 413)
        origin = request.headers.get("origin")
        if origin and urlparse(origin).hostname not in ("localhost", "127.0.0.1", "::1"):
            return JSONResponse({"detail": "请从本机工作台访问"}, 403)
        user = identity(request)
        if not user and path != "/api/login":
            return JSONResponse({"detail": "请登录"}, 401)
        request.state.user = user
        manage = path in (
            "/api/ai/config",
            "/api/ai/config/verify",
            "/api/ai/connect",
            "/api/ai/test",
            "/api/ai/logs",
            "/api/storage",
        )
        edit = request.method != "GET" and path not in (
            "/api/login",
            "/api/logout",
            "/api/route-options",
            "/api/route-options/segment",
            "/api/route-options/tradeoffs",
            "/api/risk-sandbox",
        )
        if user and (
            (manage and user["role"] not in ("admin", "maintainer"))
            or (path in ("/api/users", "/api/audit") and user["role"] != "admin")
            or (edit and user["role"] == "viewer")
            or (
                user["role"] == "maintainer"
                and path
                in (
                    "/api/ai/agent",
                    "/api/ai/route-risk",
                    "/api/ai/agent/confirm",
                    "/api/ai/parse",
                    "/api/ai/intake",
                    "/api/ai/chat",
                    "/api/ai/chats",
                    "/api/ai/history",
                )
            )
        ):
            return JSONResponse({"detail": "当前账号没有此操作权限"}, 403)
    res = await call_next(request)
    if path.startswith("/api/"):
        res.headers["Cache-Control"] = "no-store"
    res.headers["X-Content-Type-Options"] = "nosniff"
    res.headers["X-Frame-Options"] = "DENY"
    return res


app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])


def digest(pw, salt):
    return hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 600000)


def sign_in(c, response, name):
    token = secrets.token_urlsafe(40)
    c.execute("INSERT INTO sessions VALUES(?,?,?)", (token, name, time.time() + 43200))
    response.set_cookie(SESSION, token, max_age=43200, httponly=True, samesite="strict")


@app.get("/health")
def health():
    return {"service": "transit", "version": "1.0.0"}


@app.get("/api/me")
def me(request: Request):
    return request.state.user


@app.post("/api/login")
def login(data: dict, response: Response):
    name = str(data.get("name", "")).strip()
    with accounts() as c:
        row = c.execute("SELECT role,salt,hash FROM users WHERE name=?", (name,)).fetchone()
        if not row or not secrets.compare_digest(row[2], digest(str(data.get("password", "")), row[1])):
            raise HTTPException(401, "账号或密码有误")
        sign_in(c, response, name)
        return dict(name=name, role=row[0])


@app.post("/api/logout")
def logout(request: Request, response: Response):
    with accounts() as c:
        c.execute("DELETE FROM sessions WHERE token=?", (request.cookies.get(SESSION),))
    response.delete_cookie(SESSION)
    return {}


@app.get("/api/users")
def users():
    with accounts() as c:
        return [dict(name=n, role=r) for n, r in c.execute("SELECT name,role FROM users")]


@app.post("/api/users")
def create_user(request: Request, data: dict, response: Response):
    name = str(data.get("name", "")).strip()
    role = data.get("role")
    first = request.state.user.get("local")
    with accounts() as c:
        c.execute("BEGIN IMMEDIATE")
        if first and c.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            raise HTTPException(409, "管理员已启用，请重新登录")
        if data.get("remove"):
            if request.state.user["name"] == name:
                raise HTTPException(400, "不能移除自己")
            c.execute("DELETE FROM sessions WHERE name=?", (name,))
            c.execute("DELETE FROM users WHERE name=?", (name,))
            return {}
        pw = str(data.get("password", ""))
        if (
            not name
            or len(name) > 30
            or len(pw) < 8
            or role not in ("viewer", "operator", "admin", "maintainer")
            or first
            and role != "admin"
        ):
            raise HTTPException(400, "首个账户须为管理员，密码至少 8 位")
        salt = secrets.token_bytes(16)
        try:
            c.execute("INSERT INTO users VALUES(?,?,?,?)", (name, role, salt, digest(pw, salt)))
        except sqlite3.IntegrityError:
            raise HTTPException(400, "该用户名已被使用") from None
        if first:
            sign_in(c, response, name)
        return dict(name=name, role=role)


@app.get("/api/storage")
def storage_status():
    """Use the same database handle and snapshot as the operational API. Never expose connection details."""
    from storage import transaction

    with transaction() as db:
        scenario, rev = db.active()
        counts = {
            table: db.sql(f"SELECT count(*) FROM {table} WHERE scenario=?", (scenario,)).fetchone()[0]
            for table in (
                "orders",
                "clients",
                "resources",
                "documents",
                "quotes",
                "revisions",
                "products",
                "carriers",
            )
        }
        return dict(
            engine="PostgreSQL" if db.pg else "SQLite", scenario=scenario, rev=rev, counts=counts
        )


@app.get("/api/state")
def state(rev: int = -1, hour: float = -1):
    if rev >= 0:
        from storage import transaction

        with transaction() as db:
            row = db.sql(
                "SELECT rev, sim_hour FROM active_workspace JOIN workspace USING(scenario)"
            ).fetchone()
            if row and (rev, hour) == tuple(row):
                return Response(status_code=204)
    return core.state()


class ReplanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    order: str = Field(min_length=1, max_length=96)
    rev: int = Field(ge=0)
    scenario: str = Field(min_length=1, max_length=100)
    objective: Literal["cost", "fast", "stable"] = "cost"
    via: list[str] = Field(default_factory=list, max_length=1200)
    avoid: list[str] = Field(default_factory=list, max_length=1200)


@app.post("/api/replan")
def replan(body: ReplanRequest, request: Request):
    """Read-only single-order calculation. No reservation or proposal replacement."""
    state = core.state()
    if state["rev"] != body.rev or state["scenario"] != body.scenario:
        raise HTTPException(409, "当前工作区已更新，请重新打开订单。")
    if request.state.user["role"] == "maintainer" and state["scenario"] == "custom":
        raise HTTPException(403, "系统维护员仅可在内置样例中试算。")
    order = core.lookup(state, "orders", body.order)
    assigned = core.parts_by(state["plan"])[body.order]
    moving = any(core.started(p, state["hour"]) for p in assigned)
    if order.get("cancel") or order["phase"] == "delivered":
        raise HTTPException(400, "已取消或已送达的订单不能重新规划。")
    if order.get("lock"):
        raise HTTPException(400, "本单已锁定，请管理员在路线规划中解除锁定后再计算。")
    if moving:
        if len(assigned) != 1:
            raise HTTPException(400, "拆分运输已有批次发出，须保留原安排。")
        part = assigned[0]
        if part["q"] != order["q"]:
            raise HTTPException(400, "在途货量与订单不符，请核对已发运批次。")
        end = core.by_id(state["resources"])[part["legs"][-1]]["b"]
        if (
            core.started(part, state["hour"]) == len(part["legs"])
            and end == order["b"]
            and not part.get("waiting")
        ):
            raise HTTPException(400, "最后一段已启运，没有可改派的后续区段。")
    payload = dict(orderIds=[body.order], objective=body.objective, via=body.via, avoid=body.avoid)
    result = core.preview(state, payload)
    issues = []
    if body.order in result["unassigned"]:
        if result["optimal"] and core.no_capacity(state, body.order, payload):
            issues.append(core.NO_CAPACITY)
        if order.get("hold"):
            issues.append(order["hold"])
        if body.avoid or body.via:
            issues.append("当前选段限制下无法完整履约，请核对指定或避开的班次。")
        if not moving:
            origin, dest = order["a"], order["b"]
            services = state["resources"]
            if not any(r["a"] == origin for r in services):
                issues.append(f"未登记从「{origin}」出发的运输服务。")
            if not any(r["b"] == dest for r in services):
                issues.append(f"未登记到达「{dest}」的运输服务。")
            paths = core.candidates(state, body.order)
            if not issues and not paths:
                issues.append("现有班次未能连接提货节点和交付节点。")
            if any(p["pending"] for p in paths):
                issues.append("存在待确认班次，核实后才能正式调度。")
            issues.extend(issue for p in paths for issue in p["issues"])
        if not issues:
            issues.append("没有可按期完成本单的剩余运力，请核对接续班次、载重、容积与时限。")
    return dict(
        proposal=result, issues=list(dict.fromkeys(issues))[:8], rev=state["rev"], hour=state["hour"]
    )


@app.get("/api/replay/{rev}")
def replay(rev: int):
    return core.replay(rev)


@app.get("/api/monitor/{order_id}")
def monitor(order_id: str):
    import telemetry

    return telemetry.inspect(core.state(), order_id)


@app.get("/api/sample-vehicles")
def sample_vehicles():
    return Response(
        business.csv_template(vehicles=True),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="transit-vehicles.csv"'},
    )


@app.get("/api/sample-cargo")
def sample_cargo():
    return Response(
        business.csv_template(cargo=True),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="transit-cargo.csv"'},
    )


@app.get("/api/sample")
def sample():
    return Response(
        business.csv_template(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="transit-import.csv"'},
    )


@app.get("/api/audit")
def audit():
    with accounts() as c:
        return [
            dict(name=n, action=a, rev=r, time=t)
            for n, a, r, t in c.execute(
                "SELECT name,action,rev,timestamp FROM audit ORDER BY id DESC LIMIT 200"
            )
        ]


@app.post("/api/action/{action}")
def act(action: str, data: dict, request: Request):
    user = request.state.user
    if action == "batchImport":
        raise HTTPException(403, "请从工作台预览并确认导入")
    check_action(user, action, data)
    if action == "tracking":
        data = dict(data, actor=user["name"])
    try:
        if action == "import":
            data = dict(**business.decode_import(data["text"]), rev=data.get("rev"))
        result = core.act(action, data)
    except (ValueError, KeyError, TypeError, IndexError, OverflowError) as e:
        raise HTTPException(
            400, str(e) if isinstance(e, ValueError) else "输入字段有误，请检查数据"
        ) from None
    audit_action(user, action, result["rev"])
    return result


def check_action(user, action, data):
    if action == "profile" and (
        user["role"] not in ("admin", "operator")
        or data.get("kind") == "company" and user["role"] != "admin"
    ):
        raise HTTPException(403, "本公司画像须由企业管理员维护，客户和承运商画像可由调度员维护")
    lab_action = (
        action in ("advance", "clock", "drill", "switch", "generate", "reset")
        or data.get("sampleConfirmation")
        or (action == "event" and data.get("at") is not None)
    )
    if (
        action in ("approve", "reject", "import", "batchImport", "lock", "unlock", "delete") and user["role"] != "admin"
    ) or (lab_action and user["role"] not in ("admin", "maintainer")):
        raise HTTPException(403, "请主管或管理员执行")
    if type(data.get("rev")) is not int:
        raise HTTPException(400, "缺少业务数据版本，请刷新")
    if user["role"] == "maintainer":
        # Maintenance can run exercises against sample data, without altering imported operations.
        if action not in ("switch", "generate") and (
            core.state()["scenario"] == "custom"
            or data.get("scenario") == "custom"
            or action
            not in ("advance", "clock", "drill", "reset", "event", "recover", "solve", "confirm")
        ):
            raise HTTPException(403, "系统维护员仅可对内置样例开展演练")


def audit_action(user, action, rev):
    with accounts() as c:
        c.execute("INSERT INTO audit(name,action,rev) VALUES(?,?,?)", (user["name"], action, rev))


app.include_router(agent_service.routes(check_action, audit_action))
app.include_router(risk_sandbox.router)
app.include_router(batch_import.routes(check_action, audit_action))


@app.exception_handler(RequestValidationError)
async def invalid_input(request, exc):
    # Never echo submitted credentials in validation errors.
    fields = ", ".join(str(err["loc"][-1]) for err in exc.errors()[:5] if err.get("loc"))
    return JSONResponse({"detail": "请核对请求参数 " + fields}, 422)


@app.exception_handler(ValueError)
async def invalid(request, exc):
    return JSONResponse({"detail": str(exc)}, 400)


if (ROOT / "dist/index.html").exists():
    app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="site")

if __name__ == "__main__":
    import sys

    uvicorn.run(
        app, host="127.0.0.1", port=int(sys.argv[1]) if len(sys.argv) > 1 else 8765, proxy_headers=False
    )
