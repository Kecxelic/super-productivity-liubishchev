#!/usr/bin/env python3
"""Owner-only mobile view for Super Productivity Liubishchev statistics."""
from __future__ import annotations

from concurrent.futures import Future, TimeoutError as FutureTimeout
import datetime as dt
import gzip
import json
import os
import re
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.request
from http import HTTPStatus
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

LISTEN_IP = os.environ.get("LIUBISHCHEV_LISTEN_IP", "100.98.200.61")
PORT = int(os.environ.get("LIUBISHCHEV_PORT", "8734"))
SP_URL = os.environ.get("SUPER_PRODUCTIVITY_URL", "http://127.0.0.1:3876").rstrip("/")
SP_TOKEN_FILE = Path(os.environ.get("SUPER_PRODUCTIVITY_TOKEN_FILE", str(Path.home() / ".config/superProductivity/local-rest-api-token")))
CONFIG_FILE = Path(os.environ.get("LIUBISHCHEV_CONFIG_FILE", str(Path.home() / ".config/liubishchev-time/config.json")))
CERT_FILE = Path(os.environ.get("LIUBISHCHEV_CERT", str(Path.home() / ".local/share/liubishchev-time/certs/liubishchev.crt")))
KEY_FILE = Path(os.environ.get("LIUBISHCHEV_KEY", str(Path.home() / ".local/share/liubishchev-time/certs/liubishchev.key")))
STATIC_DIR = Path(__file__).resolve().parent.parent / "mobile" / "static"
OWNER_ID = os.environ.get("TAILSCALE_OWNER_ID", "3160662691934527")
DEFAULT_CONFIG = {
    "learningProject": "专注学习，自我提升",
    "choreProject": "杂活",
    "lifeProject": "生活",
    "entertainmentProject": "娱乐",
    "sleepProject": "睡眠",
}


SNAPSHOT_TTL = 2
ARCHIVE_TTL = 10
ARCHIVE_MAX_AGE = 300
REST_TIMEOUT = 2
SNAPSHOT_TIMEOUT = 9
MAX_CONFIG_BYTES = 16 * 1024
MAX_REST_BYTES = 32 * 1024 * 1024
CONFIG_LOCK = threading.Lock()
STATIC_FILES = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/style.css": ("style.css", "text/css"),
}


def config_fields(value: dict) -> dict:
    if not isinstance(value, dict):
        raise ValueError
    result = {}
    for key in DEFAULT_CONFIG.keys() & value.keys():
        name = value[key]
        if not isinstance(name, str) or len(name) > 512:
            raise ValueError
        name.encode("utf-8")
        result[key] = name
    return result


def load_config(warnings: list[str] | None = None) -> dict:
    try:
        value = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        return {**DEFAULT_CONFIG, **config_fields(value)}
    except FileNotFoundError:
        return dict(DEFAULT_CONFIG)
    except (OSError, ValueError, RecursionError):
        if warnings is not None:
            warnings.append("分类设置读取失败，暂用默认分类。")
        return dict(DEFAULT_CONFIG)


def save_config(value: dict) -> dict:
    changes = config_fields(value)
    if not changes or len(changes) != len(value):
        raise ValueError
    with CONFIG_LOCK:
        config = {**load_config(), **changes}
        CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = tempfile.NamedTemporaryFile(dir=CONFIG_FILE.parent, delete=False)
        try:
            with tmp:
                tmp.write(json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8"))
            os.replace(tmp.name, CONFIG_FILE)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
        return config


def owner_allowed(peer_ip: str, peer_port: int) -> bool:
    try:
        result = subprocess.run(
            ["/usr/bin/tailscale", "whois", "--json", f"{peer_ip}:{peer_port}"],
            capture_output=True, text=True, timeout=4, check=False,
        )
        if result.returncode != 0 or not OWNER_ID.isdigit():
            return False
        identity = json.loads(result.stdout)
        return (
            isinstance(identity, dict)
            and isinstance(identity.get("UserProfile"), dict)
            and isinstance(identity.get("Node"), dict)
            and str(identity["UserProfile"].get("ID")) == OWNER_ID
            and str(identity["Node"].get("User")) == OWNER_ID
            and not identity["Node"].get("Tags")
        )
    except (OSError, subprocess.SubprocessError, ValueError, RecursionError):
        return False


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# Never forward the local bearer token to a proxy or redirect target.
REST = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def sp_get(path: str) -> dict | list:
    token = SP_TOKEN_FILE.read_text(encoding="utf-8").strip()
    if not token:
        raise ValueError
    request = urllib.request.Request(
        f"{SP_URL}{path}",
        headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
    )
    with REST.open(request, timeout=REST_TIMEOUT) as response:
        # read1 returns after one socket read, so a trickle cannot keep a loader forever.
        deadline = time.monotonic() + REST_TIMEOUT
        body = bytearray()
        while chunk := response.read1(65536):
            body.extend(chunk)
            if len(body) > MAX_REST_BYTES or time.monotonic() > deadline:
                raise ValueError
        if response.length:
            raise ValueError
        return json.loads(body)


def unwrap(value):
    while isinstance(value, dict):
        if value.get("ok", True) is not True or value.get("error"):
            raise ValueError
        if "data" not in value:
            break
        value = value["data"]
    return value


def rows(path: str, key: str) -> list:
    result = unwrap(sp_get(path))
    if isinstance(result, dict):
        result = result.get(key, result.get("items"))
    if not isinstance(result, list) or not all(isinstance(row, dict) for row in result):
        raise ValueError
    return result


def valid_date(day: str) -> str:
    if not isinstance(day, str) or dt.date.fromisoformat(day).isoformat() != day:
        raise ValueError
    return day


def text_field(value) -> str:
    if not isinstance(value, str):
        raise ValueError
    value.encode("utf-8")
    return value


def identifier(value) -> str:
    if not value:
        raise ValueError
    return text_field(value)


def duration(value):
    if type(value) in (int, float) and 0 <= value < 2**53:
        return value
    # Older records may contain intervals. Keep only their numeric endpoints.
    if isinstance(value, list):
        intervals = []
        for interval in value:
            if not isinstance(interval, dict) or not all(
                type(interval.get(k)) in (int, float) and 0 <= interval[k] < 2**53
                for k in ("s", "e")
            ):
                raise ValueError
            intervals.append({"s": interval["s"], "e": interval["e"]})
        return intervals
    raise ValueError


def task_fields(task: dict) -> dict:
    days = task.get("timeSpentOnDay")
    children = task.get("subTaskIds", [])
    if not isinstance(days, dict) or not isinstance(children, list):
        raise ValueError
    result = {
        "id": identifier(task.get("id")), "title": text_field(task.get("title")),
        "subTaskIds": [identifier(child) for child in children],
        "timeSpentOnDay": {valid_date(day): duration(ms) for day, ms in days.items()},
    }
    for key in ("parentId", "projectId"):
        result[key] = None if task.get(key) is None else identifier(task[key])
    return result


def project_fields(project: dict) -> dict:
    theme = project.get("theme")
    color = theme.get("primary") if isinstance(theme, dict) else None
    if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{3,8}|rgba?\([0-9.,% ]+\)", color):
        color = None
    return {"id": identifier(project.get("id")), "title": text_field(project.get("title")), "theme": {"primary": color}}


class SnapshotCache:
    def __init__(self):
        self.lock = threading.Lock()
        self.future = None
        self.expires = 0.0
        self.archive = None
        self.archive_at = 0.0
        self.active_ids = set()

    def _load(self) -> dict:
        status = unwrap(sp_get("/status"))
        if not isinstance(status, dict):
            raise ValueError
        today = valid_date(status.get("todayStr"))
        active = rows("/tasks?source=active&includeDone=true", "tasks")
        tasks = {task["id"]: task for task in map(task_fields, active)}
        if not tasks and status.get("taskCount"):
            raise ValueError
        snapshot_at = int(time.time() * 1000)
        projects = [project_fields(p) for p in rows("/projects", "projects")]
        warnings = []
        # A task can move to the archive between two polls. Refresh early on removal.
        removed = self.active_ids - tasks.keys()
        if self.archive is None or removed or time.monotonic() - self.archive_at >= ARCHIVE_TTL:
            try:
                archived = rows("/tasks?source=archived&includeDone=true", "tasks")
                self.archive = [task_fields(t) for t in archived]
                self.archive_at = time.monotonic()
                self.active_ids = set(tasks)
            except (OSError, HTTPException, ValueError, RecursionError):
                if self.archive is not None and time.monotonic() - self.archive_at < ARCHIVE_MAX_AGE:
                    warnings.append("归档读取失败，暂用上次归档，近期用时可能不完整。")
                else:
                    self.archive = None
                    if not tasks:
                        raise
                    warnings.append("归档读取失败，仅统计未归档任务，历史和今日用时可能不完整。")
        if self.archive is not None:
            self.active_ids.update(tasks)
            for task in self.archive:
                tasks.setdefault(task["id"], task)

        current = status.get("currentTask")
        current_id = status.get("currentTaskId")
        if current_id is None and isinstance(current, dict):
            current_id = current.get("id")
        if current_id is not None:
            identifier(current_id)
        current_task = tasks.get(current_id)
        if current_id and current_task is None:
            warnings.append("计时任务与任务列表暂不同步，请稍后刷新。")
            if isinstance(current, dict) and current.get("id") == current_id:
                current_task = {"id": current_id, "title": text_field(current.get("title", ""))}
        return {
            "todayStr": today, "currentTaskId": current_id,
            "currentTask": current_task, "tasks": list(tasks.values()),
            "projects": projects, "warnings": warnings, "snapshotAt": snapshot_at,
        }

    def _refresh(self, future: Future) -> None:
        try:
            result = self._load()
        except Exception:
            # Share failures for one poll window too. Never retain exception data in the cache.
            result = None
        with self.lock:
            self.expires = time.monotonic() + SNAPSHOT_TTL
            future.set_result(result)

    def get(self) -> dict:
        # Only one loader may run, even if a slow upstream outlives the HTTP request.
        with self.lock:
            if self.future is None or (self.future.done() and time.monotonic() >= self.expires):
                future = Future()
                threading.Thread(target=self._refresh, args=(future,), daemon=True).start()
                self.future = future
            future = self.future
        result = future.result(timeout=SNAPSHOT_TIMEOUT)
        if result is None:
            raise ValueError
        warnings = result["warnings"].copy()
        return {**result, "warnings": warnings, "config": load_config(warnings),
                "serverTime": int(time.time() * 1000)}


CACHE = SnapshotCache()


def snapshot() -> dict:
    return CACHE.get()


class Handler(BaseHTTPRequestHandler):
    server_version = "LiubishchevMobile/0.1"
    timeout = 10

    def log_message(self, format, *args):
        return

    def _authorized(self) -> bool:
        peer = self.client_address
        return bool(peer and owner_allowed(peer[0], int(peer[1])))

    def _require_owner(self) -> bool:
        if self._authorized():
            return True
        self._json(HTTPStatus.FORBIDDEN, {"error": "owner access required"})
        return False

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        if len(body) >= 4096 and content_type.startswith("application/json"):
            self.send_header("Vary", "Accept-Encoding")
            if "gzip" in (enc.strip().lower() for enc in self.headers.get("Accept-Encoding", "").split(",")):
                body = gzip.compress(body, compresslevel=1)
                self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, payload) -> None:
        self._send(status, json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), "application/json; charset=utf-8")

    def do_GET(self):
        if not self._require_owner():
            return
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._json(HTTPStatus.OK, {"ok": True})
        elif path == "/api/snapshot":
            try:
                payload = snapshot()
            except FutureTimeout:
                self._json(HTTPStatus.GATEWAY_TIMEOUT, {"error": "读取超时，请稍后重试。"})
                return
            except (OSError, HTTPException, ValueError, RuntimeError):
                self._json(HTTPStatus.BAD_GATEWAY, {"error": "Super Productivity 数据读取失败，请稍后重试。"})
                return
            self._json(HTTPStatus.OK, payload)
        elif path in STATIC_FILES:
            filename, mime = STATIC_FILES[path]
            try:
                body = (STATIC_DIR / filename).read_bytes()
            except OSError:
                self._json(HTTPStatus.NOT_FOUND, {"error": "页面资源不可用。"})
                return
            self._send(HTTPStatus.OK, body, f"{mime}; charset=utf-8")
        else:
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_POST(self):
        if not self._require_owner():
            return
        if self.path != "/api/config":
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            return
        if self.headers.get_content_type() != "application/json":
            self._json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "请提交 JSON 配置。"})
            return
        try:
            if "Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1:
                raise ValueError
            length = int(self.headers["Content-Length"])
            if length <= 0 or length > MAX_CONFIG_BYTES:
                raise ValueError
            body = self.rfile.read(length)
            if len(body) != length:
                raise ValueError
            config = save_config(json.loads(body.decode("utf-8")))
        except (ValueError, RecursionError):
            self._json(HTTPStatus.BAD_REQUEST, {"error": "配置格式或长度无效。"})
            return
        except TimeoutError:
            self._json(HTTPStatus.REQUEST_TIMEOUT, {"error": "请求超时。"})
            return
        except OSError:
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "分类设置保存失败。"})
            return
        self._json(HTTPStatus.OK, {"ok": True, "config": config})


def main() -> None:
    if not CERT_FILE.exists() or not KEY_FILE.exists():
        raise SystemExit(f"TLS certificate missing: {CERT_FILE} / {KEY_FILE}")
    httpd = ThreadingHTTPServer((LISTEN_IP, PORT), Handler)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(certfile=str(CERT_FILE), keyfile=str(KEY_FILE))
    httpd.socket = tls.wrap_socket(httpd.socket, server_side=True, do_handshake_on_connect=False)
    print(f"Liubishchev mobile panel listening on https://{LISTEN_IP}:{PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
