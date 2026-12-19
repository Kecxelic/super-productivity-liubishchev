#!/usr/bin/env python3
"""Owner-only mobile view for Super Productivity Liubishchev statistics."""
from __future__ import annotations

import datetime as dt
import json
import os
import ssl
import subprocess
import urllib.error
import urllib.request
from http import HTTPStatus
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


def load_config() -> dict:
    try:
        value = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        return {**DEFAULT_CONFIG, **value}
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return dict(DEFAULT_CONFIG)


def save_config(value: dict) -> None:
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps({**DEFAULT_CONFIG, **value}, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, CONFIG_FILE)
    CONFIG_FILE.chmod(0o600)


def owner_allowed(peer_ip: str, peer_port: int) -> bool:
    try:
        result = subprocess.run(
            ["/usr/bin/tailscale", "whois", "--json", f"{peer_ip}:{peer_port}"],
            capture_output=True, text=True, timeout=4, check=False,
        )
        identity = json.loads(result.stdout)
        return (
            str(identity.get("UserProfile", {}).get("ID")) == OWNER_ID
            and str(identity.get("Node", {}).get("User")) == OWNER_ID
            and not identity.get("Node", {}).get("Tags")
        )
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError, ValueError):
        return False


def sp_get(path: str) -> dict | list:
    token = SP_TOKEN_FILE.read_text(encoding="utf-8").strip()
    request = urllib.request.Request(
        f"{SP_URL}{path}",
        headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(request, timeout=8) as response:
        return json.loads(response.read().decode("utf-8"))


def unwrap(value):
    if isinstance(value, dict) and "data" in value:
        return unwrap(value["data"])
    return value


def snapshot() -> dict:
    status = unwrap(sp_get("/status"))
    tasks = unwrap(sp_get("/tasks?source=all&includeDone=true"))
    projects = unwrap(sp_get("/projects"))
    if isinstance(tasks, dict):
        tasks = tasks.get("tasks", tasks.get("items", []))
    if isinstance(projects, dict):
        projects = projects.get("projects", projects.get("items", []))
    return {
        "todayStr": status.get("todayStr", dt.date.today().isoformat()),
        "currentTask": status.get("currentTask"),
        "currentTaskId": status.get("currentTaskId"),
        "tasks": tasks if isinstance(tasks, list) else [],
        "projects": projects if isinstance(projects, list) else [],
        "config": load_config(),
        "serverTime": int(dt.datetime.now().timestamp() * 1000),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "LiubishchevMobile/0.1"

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
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, payload) -> None:
        self._send(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def do_GET(self):
        if self.path == "/health":
            if not self._require_owner():
                return
            self._json(HTTPStatus.OK, {"ok": True})
            return
        if self.path == "/api/snapshot":
            try:
                self._json(HTTPStatus.OK, snapshot())
            except (OSError, urllib.error.URLError, json.JSONDecodeError) as exc:
                self._json(HTTPStatus.BAD_GATEWAY, {"error": f"Super Productivity 不可用：{exc}"})
            return
        path = self.path.split("?", 1)[0]
        if path == "/" or path == "/index.html":
            body = (STATIC_DIR / "index.html").read_bytes()
            self._send(HTTPStatus.OK, body, "text/html; charset=utf-8")
            return
        if path == "/app.js":
            self._send(HTTPStatus.OK, (STATIC_DIR / "app.js").read_bytes(), "text/javascript; charset=utf-8")
            return
        if path == "/style.css":
            self._send(HTTPStatus.OK, (STATIC_DIR / "style.css").read_bytes(), "text/css; charset=utf-8")
            return
        self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_POST(self):
        if not self._require_owner():
            return
        if self.path != "/api/config":
            self._json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            value = json.loads(self.rfile.read(length))
            if not isinstance(value, dict):
                raise ValueError("配置必须是对象")
            save_config(value)
            self._json(HTTPStatus.OK, {"ok": True, "config": load_config()})
        except (ValueError, json.JSONDecodeError, OSError) as exc:
            self._json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})


def main() -> None:
    if not CERT_FILE.exists() or not KEY_FILE.exists():
        raise SystemExit(f"TLS certificate missing: {CERT_FILE} / {KEY_FILE}")
    httpd = ThreadingHTTPServer((LISTEN_IP, PORT), Handler)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(certfile=str(CERT_FILE), keyfile=str(KEY_FILE))
    httpd.socket = tls.wrap_socket(httpd.socket, server_side=True)
    print(f"Liubishchev mobile panel listening on https://{LISTEN_IP}:{PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
