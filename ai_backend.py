"""AI gateway. Only the server can read credentials, and tools only see business snapshots."""

from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from typing import Any, Literal
import ipaddress
import json
import os
import socket
import sqlite3
import threading
import time
import uuid

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Body, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
import httpx

import conversation_store as conversations
from ai_tools import EXTRACTION_PROMPT, decide, validate_extraction

router = APIRouter(prefix="/api/ai", tags=["AI"])
_lock = threading.RLock()
_slots = threading.BoundedSemaphore(4)
roles = ("decision", "risk", "quote", "parse")
PROVIDERS = {
    "deepseek": dict(
        name="DeepSeek", base="https://api.deepseek.com", model="deepseek-flash"
    ),
    "qwen": dict(
        name="通义千问",
        base="https://dashscope.aliyuncs.com/compatible-mode/v1",
        model="qwen-plus",
    ),
    "openai": dict(
        name="OpenAI", base="https://api.openai.com/v1", model="gpt-4.1-mini"
    ),
    "custom": dict(name="其他兼容服务", base="", model=""),
}


def provider_for(base):
    """The verified endpoint determines the wire protocol, never a user-supplied label."""
    normalized = base.rstrip("/")
    if normalized == "https://api.deepseek.com/v1":
        return "deepseek"
    for code, profile in PROVIDERS.items():
        if profile["base"] == normalized:
            return code
    url = urlsplit(normalized)
    if (
        url.scheme == "https"
        and url.path == "/compatible-mode/v1"
        and (url.hostname or "").endswith(".maas.aliyuncs.com")
    ):
        return "qwen"
    return "custom"


@router.get("/providers")
def providers():
    return {
        "providers": [dict(id=code, **values) for code, values in PROVIDERS.items()]
    }


def directory():
    root = Path(os.getenv("TRANSIT_DATA", "runtime"))
    root.mkdir(mode=0o700, exist_ok=True, parents=True)
    return root


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


@contextmanager
def db():
    conn = sqlite3.connect(directory() / "ai.sqlite3", timeout=8)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            conn.executescript("""
            CREATE TABLE IF NOT EXISTS settings(
              id INTEGER PRIMARY KEY CHECK(id=1), body TEXT, secret TEXT,
              version TEXT, verified TEXT, failure TEXT);
            CREATE TABLE IF NOT EXISTS provider_profiles(
              base TEXT PRIMARY KEY, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS requests(
              id INTEGER PRIMARY KEY, at TEXT, actor TEXT, role TEXT, model TEXT,
              ok INTEGER, ms INTEGER, input INTEGER, output INTEGER, fee REAL, error TEXT);
            CREATE TABLE IF NOT EXISTS turns(
              id INTEGER PRIMARY KEY, at TEXT, actor TEXT, scenario TEXT, oid TEXT,
              thread TEXT, message TEXT, reply TEXT);
            CREATE INDEX IF NOT EXISTS turns_by_actor ON turns(actor,scenario,oid,thread,id);
            """)
            yield conn
    finally:
        conn.close()


def vault():
    key = os.getenv("TRANSIT_AI_MASTER_KEY")
    if not key:
        path = directory() / ".ai-key"
        with _lock:
            if not path.exists():
                with os.fdopen(
                    os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
                ) as f:
                    f.write(Fernet.generate_key())
            key = path.read_bytes()
    try:
        return Fernet(key)
    except (ValueError, TypeError):
        raise HTTPException(500, "模型主密钥无效，请核对 TRANSIT_AI_MASTER_KEY")


class Config(BaseModel):
    model_config = ConfigDict(
        extra="ignore", str_strip_whitespace=True, allow_inf_nan=False
    )
    base: str = Field(min_length=8, max_length=400)
    model: str = Field(min_length=1, max_length=120)
    bindings: dict[str, str] = Field(default_factory=dict, max_length=4)
    temperature: float = Field(default=0.2, ge=0, le=2)
    timeout: int = Field(default=35, ge=3, le=120)
    tokens: int = Field(default=1600, ge=256, le=8192)
    rounds: int = Field(default=4, ge=2, le=6)
    inputRate: float = Field(default=0, ge=0, le=100000)
    outputRate: float = Field(default=0, ge=0, le=100000)
    enabled: bool = True
    allowNoKey: bool = False
    key: str = Field(default="", max_length=2048, repr=False)
    clear: bool = False
    version: str | None = Field(default=None, max_length=64, exclude=True)


class Connect(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider: Literal["deepseek", "qwen", "openai", "custom"] = "deepseek"
    key: str = Field(default="", max_length=2048, repr=False)
    version: str | None = Field(default=None, max_length=64)
    base: str = Field(default="", max_length=400)
    model: str = Field(default="", max_length=120)


def decrypt(ciphertext):
    if not ciphertext:
        return ""
    try:
        return vault().decrypt(ciphertext.encode()).decode()
    except InvalidToken:
        raise HTTPException(500, "模型密钥解密失败，请管理员重新保存 API Key") from None


def settings(secret=False):
    with db() as cx:
        row = cx.execute("SELECT * FROM settings").fetchone()
    if not row:
        # Preserve legacy OPENAI_* setups without ever sending an OpenAI key to
        # the newly selected default service on a fresh install.
        legacy = any(
            os.getenv(name)
            for name in ("OPENAI_BASE_URL", "OPENAI_MODEL", "OPENAI_API_KEY")
        )
        default = PROVIDERS["openai" if legacy else "deepseek"]
        base = os.getenv("OPENAI_BASE_URL") or default["base"]
        cfg = Config(
            base=base,
            model=os.getenv("OPENAI_MODEL")
            or PROVIDERS[provider_for(base)]["model"]
            or default["model"],
        )
        key = os.getenv("OPENAI_API_KEY", "")
        return {
            **cfg.model_dump(exclude={"key", "clear"}),
            "version": "env",
            "verifiedAt": None,
            "hasKey": bool(key),
            "key": key if secret else "",
            "failure": "",
        }
    key = decrypt(row["secret"]) if secret else ""
    stored = json.loads(row["body"])
    # A successful legacy plain-text ping did not prove any of these capabilities.
    return {
        "allowNoKey": False,
        **stored,
        "version": row["version"],
        "verifiedAt": row["verified"] if stored.get("probes") else None,
        "hasKey": bool(row["secret"]),
        "key": key,
        "failure": row["failure"],
    }


def loopback(base):
    try:
        return urlsplit(base).hostname in ("localhost", "127.0.0.1", "::1")
    except ValueError:
        return False


def public(cfg):
    no_key = cfg.get("allowNoKey") and cfg["version"] != "env" and loopback(cfg["base"])
    configured = bool(cfg["enabled"] and (cfg["hasKey"] or no_key))
    probes = cfg.get("probes", [])
    provider = provider_for(cfg["base"])
    return {
        "provider": provider,
        "name": PROVIDERS[provider]["name"],
        "version": cfg["version"],
        "configured": configured,
        "verified": bool(
            configured
            and cfg["verifiedAt"]
            and not cfg["failure"]
            and "tools" in probes
            and "parse" in probes
        ),
        "verifiedAt": cfg["verifiedAt"],
        "toolsVerified": configured and "tools" in probes,
        "parseVerified": configured and "parse" in probes,
        "model": cfg["bindings"].get("decision") or cfg["model"],
    }


def require_service():
    cfg = settings()
    if not public(cfg)["configured"]:
        raise HTTPException(
            503, "尚未配置或启用模型服务，请管理员在「AI 服务」中保存并连接。"
        )
    cfg = settings(True)
    if not public(cfg)["configured"]:
        raise HTTPException(503, "模型服务配置已改变，请重新检查。")
    return cfg


def validate_base(base, resolve=False):
    try:
        u = urlsplit(base)
        host = u.hostname
        local = loopback(base)
        if (
            not host
            or u.port == 0
            or u.username is not None
            or u.query
            or u.fragment
            or "\\" in base
            or any(c.isspace() for c in base)
            or (u.scheme != "https" and not (local and u.scheme == "http"))
        ):
            raise ValueError()
        if resolve and not local:
            results = socket.getaddrinfo(host, u.port or 443, type=socket.SOCK_STREAM)
            if not results or any(
                not ipaddress.ip_address(r[4][0]).is_global for r in results
            ):
                raise ValueError()
    except (ValueError, OSError):
        raise ModelError("请核对服务地址与 DNS，支持公网 HTTPS 或本机回环地址")


class ModelError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


class ToolBatchLimit(ModelError):
    """A valid provider connection can still exceed our per-message work limit."""


def read_message(obj, tools, require_tools):
    choice = obj["choices"][0]
    if choice.get("finish_reason") in ("length", "content_filter"):
        raise ModelError("模型输出被截断或已被服务商拦截，本轮未保存。")
    message = choice["message"]
    content, calls = message.get("content"), message.get("tool_calls")
    if require_tools and not calls:
        raise ModelError("模型未按要求调用工具，请确认模型支持原生工具调用。")
    if not calls:
        if not isinstance(content, str) or not content.strip():
            raise ModelError("模型没有返回有效正文，请检查输出长度与模型兼容性。")
        return {"role": "assistant", "content": content}
    if tools and isinstance(calls, list) and len(calls) > 8:
        raise ToolBatchLimit("单轮查询过多，请分批查询，每轮最多 8 个工具调用。")
    if not tools or not isinstance(calls, list):
        raise ModelError("模型返回了无效的工具调用数量。")
    allowed = {t["function"]["name"]: t["function"]["parameters"] for t in tools}
    seen = set()
    clean = []
    for call in calls:
        ident, fn = call["id"], call["function"]
        if (
            not isinstance(ident, str)
            or not ident
            or ident in seen
            or call.get("type") != "function"
        ):
            raise ModelError("工具调用标识不合法。")
        seen.add(ident)
        spec = allowed.get(fn["name"])
        if spec is None or not isinstance(fn["arguments"], str):
            raise ModelError("模型请求了未授权或格式有误的工具。")
        args = json.loads(fn["arguments"])
        if (
            not isinstance(args, dict)
            or args.keys() - spec["properties"].keys()
            or set(spec.get("required", [])) - args.keys()
        ):
            raise ModelError("模型返回的工具参数与接口定义不一致。")
        clean.append(
            {
                "id": ident,
                "type": "function",
                "function": {"name": fn["name"], "arguments": fn["arguments"]},
            }
        )
    return {
        "role": "assistant",
        "content": content if isinstance(content, str) else None,
        "tool_calls": clean,
    }


def probes(cfg, checks, failure=""):
    with db() as cx:
        cx.execute(
            """UPDATE settings SET body=json_set(body,'$.probes',json(?)),
                      verified=?,failure=? WHERE version=?""",
            (
                dumps(checks),
                now() if len(checks) == 2 and not failure else None,
                failure,
                cfg["version"],
            ),
        )


def request_payload(cfg, model, messages, tools, require_tools, role):
    provider = provider_for(cfg["base"])
    payload = {
        "model": model,
        "messages": messages,
        "temperature": cfg["temperature"],
        "max_tokens": cfg["tokens"],
    }
    if provider == "deepseek":
        # DeepSeek's default thinking mode rejects forced function calls.
        payload["thinking"] = {"type": "disabled"}
    elif provider == "qwen" and model.lower().startswith("qwen"):
        payload["enable_thinking"] = False
    elif provider == "openai":
        payload["max_completion_tokens"] = payload.pop("max_tokens")
        if model.startswith(("o1", "o3", "o4", "gpt-5")):
            payload.pop("temperature")
    if tools:
        choice = "required" if require_tools else "auto"
        if provider == "qwen" and require_tools:
            # Qwen accepts a named tool, but not tool_choice='required'.
            # With multiple tools the application still enforces a real call.
            choice = (
                {"type": "function", "function": {"name": tools[0]["function"]["name"]}}
                if len(tools) == 1
                else "auto"
            )
        payload.update(tools=tools, tool_choice=choice)
    if role == "parse":
        payload["response_format"] = {"type": "json_object"}
    return payload


def call_model(
    cfg,
    actor,
    role,
    messages,
    tools=None,
    test=False,
    require_tools=False,
    validator=None,
    receipts=None,
):
    model = cfg["bindings"].get(role) or cfg["model"]
    started = time.monotonic()
    failure = ""
    oversized = False
    input_count = output_count = fee = None
    try:
        validate_base(cfg["base"], resolve=True)
        payload = request_payload(cfg, model, messages, tools, require_tools, role)
        if not public(cfg)["configured"]:
            raise ModelError("模型服务尚未配置或已停用。", 503)
        response = httpx.post(
            cfg["base"].rstrip("/") + "/chat/completions",
            json=payload,
            headers={"Authorization": "Bearer " + cfg["key"]} if cfg["key"] else {},
            timeout=cfg["timeout"],
            follow_redirects=False,
            trust_env=not loopback(cfg["base"]),
        )
        if not response.is_success:
            reason = {
                400: "检查参数、模型或工具调用支持",
                401: "API Key 无效",
                402: "账户可用额度不足，请检查服务商余额",
                403: "无模型权限",
                404: "核对模型名与 Base URL",
                429: "额度不足或请求过于频繁",
            }.get(response.status_code, "请检查服务状态")
            raise ModelError(f"模型服务 HTTP {response.status_code}，{reason}")
        obj = response.json()
        usage = obj.get("usage") or {}
        if all(
            isinstance(usage.get(k), int) and usage[k] >= 0
            for k in ("prompt_tokens", "completion_tokens")
        ):
            input_count, output_count = (
                usage["prompt_tokens"],
                usage["completion_tokens"],
            )
            if cfg["inputRate"] or cfg["outputRate"]:
                fee = (
                    input_count * cfg["inputRate"] + output_count * cfg["outputRate"]
                ) / 1000000
        message = read_message(obj, tools, require_tools)
        if validator is not None:
            try:
                return validator(message)
            except (TypeError, ValueError, KeyError, IndexError, AttributeError):
                raise ModelError(
                    "模型响应未通过结构化结果校验，请核对模型能力与输出格式。"
                ) from None
        return message
    except ModelError as exc:
        oversized = isinstance(exc, ToolBatchLimit)
        failure = str(exc)
        raise
    except httpx.TimeoutException:
        failure = "模型请求超时，请检查服务或调高超时时间"
        raise ModelError(failure, 504) from None
    except (httpx.HTTPError, OSError):
        failure = "无法连接模型服务，请检查网络、证书及地址"
    except (TypeError, KeyError, IndexError, AttributeError, ValueError):
        failure = "响应不符合 Chat Completions 格式，请检查模型与端点"
    finally:
        elapsed = round((time.monotonic() - started) * 1000)
        with db() as cx:
            record = cx.execute(
                "INSERT INTO requests VALUES(NULL,?,?,?,?,?,?,?,?,?,?)",
                (
                    now(),
                    actor,
                    ("test/" if test else "") + role,
                    model,
                    not failure,
                    elapsed,
                    input_count,
                    output_count,
                    fee,
                    failure,
                ),
            )
        if receipts is not None and not failure:
            receipts.append(
                dict(
                    requestId=record.lastrowid,
                    model=model,
                    ms=elapsed,
                    input=input_count,
                    output=output_count,
                )
            )
        if failure and not test and not oversized:
            invalid = "parse" if role == "parse" else "tools"
            probes(cfg, [p for p in cfg.get("probes", []) if p != invalid], failure)
    raise ModelError(failure)


@router.get("/status")
def status():
    return public(settings())


@router.get("/config")
def config():
    cfg = settings()
    cfg.pop("key")
    info = public(cfg)
    cfg.pop("probes", None)
    return {**cfg, **{k: v for k, v in info.items() if k != "model"}}


def validate_config(c):
    try:
        validate_base(c.base)
    except ModelError as e:
        raise HTTPException(400, str(e))
    if c.allowNoKey and (not loopback(c.base) or (c.key and not c.clear)):
        raise HTTPException(
            400, "免密仅适用于明确保存的本机回环模型地址，且不能同时提交密钥。"
        )
    if any(k not in roles or len(v) > 120 for k, v in c.bindings.items()):
        raise HTTPException(400, "角色或模型名无效")
    if c.key and (not c.key.isascii() or not c.key.isprintable() or " " in c.key):
        raise HTTPException(400, "API Key 不能包含空格或特殊控制字符")
    if c.key and any(
        c.key in value for value in [c.base, c.model, *c.bindings.values()]
    ):
        raise HTTPException(400, "请将 API Key 仅填写在密钥输入框内。")


def check_version(expected, version):
    if expected is not None and expected != version:
        raise HTTPException(409, "模型设置已被更新，请刷新后重试。")


def commit_config(c, key, version, verified=False):
    """Publish the entire verified candidate with a single compare-and-swap."""
    body = c.model_dump(exclude={"key", "clear"})
    body["base"] = body["base"].rstrip("/")
    if verified:
        body["probes"] = ["tools", "parse"]
    ciphertext = vault().encrypt(key.encode()).decode() if key else ""
    stamp = uuid.uuid4().hex
    with _lock, db() as cx:
        cx.execute("BEGIN IMMEDIATE")
        current = cx.execute("SELECT * FROM settings WHERE id=1").fetchone()
        check_version(version, current["version"] if current else "env")
        # Only the active settings row has a credential. Per-endpoint preferences
        # never contain a key or reusable capability verification.
        if current:
            previous = json.loads(current["body"])
            old_base = previous["base"].rstrip("/")
            if old_base != body["base"]:
                preferences = Config.model_validate(previous).model_dump(
                    exclude={"clear", "key"}
                )
                cx.execute(
                    "INSERT OR REPLACE INTO provider_profiles(base,body) VALUES(?,?)",
                    (old_base, dumps(preferences)),
                )
        cx.execute("DELETE FROM provider_profiles WHERE base=?", (body["base"],))
        cx.execute(
            "INSERT OR REPLACE INTO settings VALUES(1,?,?,?,?,?)",
            (dumps(body), ciphertext, stamp, now() if verified else None, ""),
        )
    result = config()
    check_version(stamp, result["version"])
    return result


def maintenance_candidate(c):
    validate_config(c)
    old = settings(secret=not (c.key or c.clear))
    check_version(c.version, old["version"])
    if c.allowNoKey and old["hasKey"] and not c.clear:
        raise HTTPException(400, "启用本机免密前请确认移除旧密钥。")
    if (
        old["hasKey"]
        and old["base"].rstrip("/") != c.base.rstrip("/")
        and not c.key
        and not c.clear
    ):
        raise HTTPException(
            400, "服务地址已改变，请重新输入对应的 API Key 或移除旧密钥"
        )
    key = "" if c.clear else (c.key or old["key"])
    return c.model_copy(update={"key": key}), old["version"]


@router.post("/config")
def save(c: Config):
    candidate, version = maintenance_candidate(c)
    return commit_config(candidate, candidate.key, version)


PROBE_TOOL = [
    {
        "type": "function",
        "function": {
            "name": "read_probe",
            "description": "读取本次随机校验码。没有任何业务数据。",
            "parameters": {
                "type": "object",
                "properties": {},
                "additionalProperties": False,
            },
        },
    }
]


def verify_tools(cfg, actor, role):
    messages = [
        {
            "role": "user",
            "content": "调用 read_probe 一次，取得校验码后只回复该校验码。",
        }
    ]

    def one_call(message):
        if len(message["tool_calls"]) != 1:
            raise ModelError("工具探针需要一次且仅一次调用。")
        return message

    assistant = call_model(
        cfg,
        actor,
        role,
        messages,
        PROBE_TOOL,
        test=True,
        require_tools=True,
        validator=one_call,
    )
    receipt = uuid.uuid4().hex[:10]

    def verify_receipt(message):
        if receipt not in message["content"]:
            raise ModelError("模型未能读取工具返回的校验码。")

    return call_model(
        cfg,
        actor,
        role,
        [
            *messages,
            assistant,
            {
                "role": "tool",
                "tool_call_id": assistant["tool_calls"][0]["id"],
                "content": dumps({"receipt": receipt}),
            },
        ],
        test=True,
        validator=verify_receipt,
    )


def extract(cfg, actor, text, test=False, *, hour=0):
    def result(message):
        data = validate_extraction(message["content"], hour=hour)
        if test and (data.get("kind") != "update" or data.get("deltaT") != -2):
            raise ModelError("模型未准确识别合成样例中的相对改期。")
        return data

    return call_model(
        cfg,
        actor,
        "parse",
        [
            {"role": "system", "content": EXTRACTION_PROMPT},
            {"role": "user", "content": text},
        ],
        test=test,
        validator=result,
    )


def verify_service(cfg, actor, *, active):
    done = []
    checks = []
    try:
        for role in ("decision", "risk", "quote"):
            model = cfg["bindings"].get(role) or cfg["model"]
            if model not in done:
                verify_tools(cfg, actor, role)
                done.append(model)
        checks.append("tools")
        model = cfg["bindings"].get("parse") or cfg["model"]
        extract(cfg, actor, "将原订单的收货日期提前 2 天。", test=True)
        if model not in done:
            done.append(model)
        checks.append("parse")
    except ModelError as exc:
        if active:
            probes(cfg, checks, str(exc))
        raise HTTPException(exc.status, f"{model} · {exc}")
    if active:
        probes(cfg, checks)
    return done


@router.post("/test")
def test_connection(request: Request):
    cfg = require_service()
    if cfg["version"] == "env":
        raise HTTPException(400, "请先保存当前模型配置")
    done = verify_service(cfg, request.state.user["name"], active=True)
    if settings()["version"] != cfg["version"]:
        raise HTTPException(409, "验证期间配置已变更，请按新配置重新验证。")
    return {"models": done, **config()}


def build_candidate(choice, old):
    if (
        not choice.key
        and not choice.base
        and not choice.model
        and choice.provider == provider_for(old["base"])
    ):
        # "Verify and enable" must target the existing endpoint, including
        # workspace-specific Qwen URLs, /v1 aliases and keyless loopback profiles.
        current = settings(True)
        check_version(old["version"], current["version"])
        if current["base"] != old["base"]:
            raise HTTPException(409, "服务地址已变化，请刷新后重试。")
        c = Config.model_validate({**current, "enabled": True})
        validate_config(c)
        return c
    preset = PROVIDERS[choice.provider]
    if choice.provider == "custom":
        base = choice.base or (
            old["base"] if provider_for(old["base"]) == "custom" else ""
        )
        if not base:
            raise HTTPException(400, "请在高级设置中指定兼容服务地址和模型。")
    else:
        base = preset["base"]
        if choice.base and choice.base.rstrip("/") != base:
            raise HTTPException(
                400, "官方服务只接受预设地址，自定义地址请使用其他兼容服务。"
            )
    base = base.rstrip("/")
    same = old["base"].rstrip("/") == base
    profile = old if same else {}
    if not same:
        with db() as cx:
            previous = cx.execute(
                "SELECT body FROM provider_profiles WHERE base=?", (base,)
            ).fetchone()
        if previous:
            profile = json.loads(previous["body"])
    overrides = choice.model if choice.provider == "custom" else ""
    model = overrides or profile.get("model") or preset["model"]
    if not model:
        raise HTTPException(400, "请在高级设置中指定兼容服务的模型名。")
    key = choice.key
    if not key and same and old["hasKey"]:
        prior = settings(True)
        check_version(old["version"], prior["version"])
        key = prior["key"]
    if not key:
        raise HTTPException(400, "请填写对应服务商的 API Key。")
    try:
        c = Config.model_validate(
            {
                **profile,
                "base": base,
                "model": model,
                "key": key,
                "enabled": True,
                "allowNoKey": False,
                "clear": False,
            }
        )
    except ValidationError:
        raise HTTPException(400, "请核对模型名、服务地址和连接参数。") from None
    validate_config(c)
    return c


def verify_candidate(request, c, version):
    candidate = {
        **c.model_dump(exclude={"clear"}),
        "hasKey": bool(c.key),
        "version": uuid.uuid4().hex,
        "failure": "",
        "verifiedAt": None,
    }
    if not public(candidate)["configured"]:
        raise HTTPException(
            400, "请启用模型服务并填写 API Key，免密仅可用于本机回环地址。"
        )
    verify_service(candidate, request.state.user["name"], active=False)
    return commit_config(c, c.key, version, verified=True)


@router.post("/config/verify")
def verify_config(request: Request, body: Any = Body(...)):
    try:
        c = Config.model_validate(body)
    except ValidationError:
        raise HTTPException(400, "请检查模型服务的地址、密钥与模型参数。") from None
    candidate, version = maintenance_candidate(c)
    return verify_candidate(request, candidate, version)


@router.post("/connect")
def connect(request: Request, body: Any = Body(...)):
    # Validate manually so FastAPI never echoes invalid key input in a 422 detail.
    try:
        choice = Connect.model_validate(body)
    except ValidationError:
        raise HTTPException(400, "请检查服务商与 API Key 格式。") from None
    old = settings()
    check_version(choice.version, old["version"])
    c = build_candidate(choice, old)
    return verify_candidate(request, c, old["version"])


@router.get("/logs")
def logs():
    with db() as cx:
        recent = [
            dict(x)
            for x in cx.execute("SELECT * FROM requests ORDER BY id DESC LIMIT 80")
        ]
        stats = dict(
            cx.execute("""SELECT count(*) n, sum(ok) ok, sum(input) input, sum(output) output,
                                 sum(fee) fee, count(fee) priced FROM requests""").fetchone()
        )
    return {"items": recent, "stats": stats}


class Parse(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    hour: float | None = Field(default=None, ge=0, allow_inf_nan=False)


def call_fn(cfg, actor, role, receipts=None):
    def run(messages, tools=None, require_tools=False):
        return call_model(
            cfg,
            actor,
            role,
            messages,
            tools,
            require_tools=require_tools,
            receipts=receipts,
        )

    return run


@router.post("/parse")
def parse(request: Request, body: Parse):
    from storage import transaction

    def business_day():
        with transaction() as db:
            scenario, hour = db.sql(
                "SELECT scenario,sim_hour FROM active_workspace JOIN workspace USING(scenario)"
            ).fetchone()
            return scenario, int(hour // 24)

    cfg = require_service()
    scenario, day = business_day()
    try:
        result = extract(cfg, request.state.user["name"], body.text, hour=day * 24)
        if "depart" in result and (
            (body.hour is not None and int(body.hour // 24) != day)
            or business_day() != (scenario, day)
        ):
            raise HTTPException(409, "当前业务日期已变化，请刷新后重新提取发车日")
        return result
    except ModelError as e:
        raise HTTPException(e.status, str(e)) from None


class Conversation(BaseModel):
    scenario: str = Field(default="", max_length=100)
    before: int | None = Field(default=None, ge=1)
    lab: bool = False
    order: str = Field(max_length=96)
    thread: str = Field(default="", max_length=64)


class Chat(Conversation):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(default="", max_length=64)
    rev: int | None = Field(default=None, ge=0)
    quote: str | None = Field(default=None, max_length=96)
    text: str = Field(min_length=1, max_length=2400)
    role: Literal["decision", "risk", "quote"] = "decision"
    scenario: str = Field(max_length=100)


def recent(actor, scenario, order, thread, lab=False):
    with db() as cx:
        rows = cx.execute(
            """SELECT at,message,reply FROM turns WHERE actor=? AND scenario=? AND oid=?
                          AND thread=? AND json_extract(reply,'$.engine')='model'
                          AND coalesce(json_extract(reply,'$.lab'),0)=? ORDER BY id DESC LIMIT 15""",
            (actor, scenario, order, thread, lab),
        ).fetchall()
    return [
        {"at": r["at"], "question": r["message"], **json.loads(r["reply"])}
        for r in reversed(rows)
    ]


history = conversations.history
router.get("/history")(history)


@router.post("/chats")
def chats(request: Request, body: Conversation):
    return conversations.chats(request, body)


@router.post("/chat")
def chat(request: Request, body: Chat):
    if body.lab and request.state.user.get("role") != "admin":
        raise HTTPException(403, "当前账号无权发起演练分析")
    from core import state

    cfg = require_service()
    s = state()
    if body.rev is not None and s["rev"] != body.rev:
        raise HTTPException(409, "工作区版本已变化，请刷新后重新提问。")
    if s["scenario"] != body.scenario or not any(
        o["id"] == body.order for o in s["orders"]
    ):
        raise HTTPException(409, "场景或订单已切换，请刷新后重新提问")
    quote = next(
        (
            q
            for q in s.get("quotes", [])
            if q["id"] == body.quote and q["order"] == body.order
        ),
        None,
    )
    if body.quote and not quote:
        raise HTTPException(409, "未找到该运单的指定报价，请核对报价与当前业务场景。")
    if not body.text.strip():
        raise HTTPException(400, "请输入分析需求")
    if not _slots.acquire(False):
        raise HTTPException(429, "分析任务较多，请稍后重试")
    try:
        actor = request.state.user["name"]
        thread = body.thread or uuid.uuid4().hex
        receipts = []
        invoke = call_fn(cfg, actor, body.role, receipts)
        history, notes = conversations.context(
            actor,
            s,
            body.lab,
            thread,
            body.reference,
            customer=body.role == "quote" or bool(quote),
            order=body.order,
            quote=body.quote,
        )
        key = (actor, s["scenario"], int(body.lab))
        if not body.lab:
            # Scheduled exercises must not appear in operational risk reports.
            s["events"] = [e for e in s["events"] if e["status"] != "scheduled"]
        try:
            reply = decide(
                s,
                body.order,
                body.text,
                body.role,
                history,
                invoke,
                cfg["rounds"],
                quote,
                lab=body.lab,
                notes=notes,
                recall=lambda query: conversations.recall(key, thread, query),
            )
        except ModelError as exc:
            raise HTTPException(exc.status, str(exc))
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            raise HTTPException(
                502, "模型没有返回有效结果，请核对订单与模型工具支持。"
            ) from exc
        reply.update(
            engine="model",
            requests=receipts,
            lab=body.lab,
            model=cfg["bindings"].get(body.role) or cfg["model"],
            quote=body.quote,
            rev=s["rev"],
            hour=s["hour"],
            role=body.role,
        )
        stamp = now()
        if body.reference and "citedConversation" in notes:
            reply["cited"] = notes["citedConversation"]["title"]
        mid = conversations.save(
            actor, s, body.order, thread, stamp, body.text, reply, cfg
        )
        return {
            "at": stamp,
            "question": body.text,
            "thread": thread,
            "messageId": mid,
            **reply,
        }
    finally:
        _slots.release()
