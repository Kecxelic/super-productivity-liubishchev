"""Offline contract tests. No Tailscale, sockets, personal data or live config."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from http.client import HTTPMessage, IncompleteRead
import gzip
import io
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

from server import server as app


real_sp_get = app.sp_get
ACTIVE = "/tasks?source=active&includeDone=true"
ARCHIVED = "/tasks?source=archived&includeDone=true"
DAY = "2026-02-28"


def task(key, ms, **more):
    return {"id": key, "title": f"item {key}", "projectId": "p", "notes": "secret",
            "attachments": ["secret"], "timeSpentOnDay": {DAY: ms}, **more}


class ServerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.config = Path(directory.name) / "test" / "config.json"
        self.cache = app.SnapshotCache()
        self.responses = {
            "/status": {"ok": True, "data": {"todayStr": DAY, "currentTaskId": "a",
                                             "currentTask": task("a", 5)}},
            ACTIVE: {"data": {"tasks": [task("a", 5, subTaskIds=["b"])]}},
            ARCHIVED: {"data": {"items": [task("a", 999), task("b", 3, parentId="a")]}},
            "/projects": {"data": {"data": [{"id": "p", "title": "example", "notes": "secret",
                                              "theme": {"primary": "#123456", "extra": "secret"}}]}},
        }
        self.get = Mock(side_effect=self.fetch)
        self.patch(app, "sp_get", self.get)
        self.patch(app, "CONFIG_FILE", self.config)
        self.patch(app, "CACHE", self.cache)

    def patch(self, module, name, value):
        patcher = patch.object(module, name, value)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def fetch(self, path):
        result = self.responses[path]
        if isinstance(result, Exception):
            raise result
        return result

    def request(self, path, *, owner=True, body=None, length=None, mime="application/json"):
        handler = object.__new__(app.Handler)
        handler.path = path
        handler.client_address = ("127.0.0.1", 10000)
        handler._send = Mock()
        handler.headers = HTTPMessage()
        with patch.object(app, "owner_allowed", return_value=owner):
            if body is None:
                handler.do_GET()
            else:
                handler.headers["Content-Type"] = mime
                handler.headers["Content-Length"] = str(len(body) if length is None else length)
                handler.rfile = io.BytesIO(body)
                handler.do_POST()
        handler._send.assert_called_once()
        status, output, mime = handler._send.call_args.args
        return status, json.loads(output) if mime.startswith("application/json") else output

    def test_snapshot_contract_and_privacy(self):
        extra = task("c", [{"s": 5, "e": 8, "location": "secret"}])
        self.responses[ARCHIVED]["data"]["items"].extend([extra, extra])
        code, data = self.request("/api/snapshot")
        self.assertEqual(code, 200)
        self.assertEqual(set(data), {"todayStr", "currentTask", "currentTaskId", "tasks", "projects",
                                     "config", "serverTime", "snapshotAt", "warnings"})
        self.assertEqual(data["warnings"], [])
        self.assertEqual(data["todayStr"], DAY)
        self.assertEqual(data["currentTaskId"], "a")
        self.assertEqual(data["config"], app.DEFAULT_CONFIG)
        self.assertIsInstance(data["snapshotAt"], int)
        self.assertGreater(data["snapshotAt"], 10**12)
        self.assertLessEqual(data["snapshotAt"], data["serverTime"])
        self.assertNotIn("secret", json.dumps(data))
        self.assertEqual([t["id"] for t in data["tasks"]], ["a", "b", "c"])
        self.assertEqual(data["tasks"][0], {"id": "a", "title": "item a", "projectId": "p",
                                          "parentId": None, "subTaskIds": ["b"], "timeSpentOnDay": {DAY: 5}})
        self.assertEqual(data["tasks"][1]["parentId"], "a")
        self.assertEqual(data["tasks"][2]["timeSpentOnDay"][DAY], [{"s": 5, "e": 8}])
        self.assertEqual(data["currentTask"], data["tasks"][0])
        self.assertEqual(data["projects"], [{"id": "p", "title": "example", "theme": {"primary": "#123456"}}])

    def test_real_empty_lists_are_valid(self):
        self.responses.update({ACTIVE: [], ARCHIVED: [], "/projects": {"projects": []}, "/status": {"todayStr": DAY}})
        result = app.snapshot()
        self.assertEqual(result["tasks"], [])
        self.assertEqual(result["warnings"], [])
        self.assertIsNone(result["currentTask"])

    def test_core_errors_cannot_be_mistaken_for_zero(self):
        for path, value in [
            ("/status", {"todayStr": "2026-02-30"}), ("/status", []), ("/status", {"ok": False, "data": {"todayStr": DAY}}),
            (ACTIVE, OSError("secret")), (ACTIVE, {"ok": False, "data": []}), (ACTIVE, {"data": {}}),
            (ACTIVE, [None]), (ACTIVE, [{"id": "x", "title": "x"}]), (ACTIVE, [task("a", True)]),
            (ACTIVE, [task("a", float("nan"))]), (ACTIVE, [task("a", [{}])]), (ACTIVE, [task("a", 2, subTaskIds="b")]),
            ("/projects", IncompleteRead(b"secret")), ("/projects", {"items": None}), ("/projects", [42]),
        ]:
            with self.subTest(path=path, value=value), patch.dict(self.responses, {path: value}), patch.object(app, "CACHE", app.SnapshotCache()):
                code, data = self.request("/api/snapshot")
                self.assertEqual(code, 502)
                self.assertEqual(set(data), {"error"})
                self.assertNotIn("secret", data["error"])

    def test_archive_unavailable_then_recovers(self):
        with patch.dict(self.responses, {ARCHIVED: {"ok": False, "error": "secret"}}):
            result = app.snapshot()
        self.assertEqual(len(result["tasks"]), 1)
        self.assertIn("仅统计", result["warnings"][0])
        self.assertNotIn("secret", result["warnings"][0])
        self.cache.expires = 0
        recovered = app.snapshot()
        self.assertEqual(recovered["warnings"], [])
        self.assertEqual(len(recovered["tasks"]), 2)

    def test_archive_expiry_and_failure_bound(self):
        app.snapshot()
        self.responses[ARCHIVED] = TimeoutError("secret")
        self.cache.expires = 0
        self.assertEqual(app.snapshot()["warnings"], [])
        self.assertEqual(self.get.call_count, 7)
        self.cache.archive_at -= app.ARCHIVE_TTL
        self.cache.expires = 0
        stale = app.snapshot()
        self.assertEqual(len(stale["tasks"]), 2)
        self.assertIn("上次归档", stale["warnings"][0])
        self.cache.archive_at -= app.ARCHIVE_MAX_AGE
        self.cache.expires = 0
        self.assertEqual(len(app.snapshot()["tasks"]), 1)

    def test_task_moved_to_archive_before_expiry(self):
        app.snapshot()
        self.responses[ACTIVE] = []
        self.responses[ARCHIVED] = [task("a", 9)]
        self.cache.expires = 0
        self.assertEqual(app.snapshot()["tasks"][0]["timeSpentOnDay"], {DAY: 9})
        self.assertEqual(self.get.call_count, 8)

    def test_concurrent_refresh_shared(self):
        entered, release = threading.Event(), threading.Event()

        def blocked(path):
            if path == "/status":
                entered.set()
                release.wait(5)
            return self.fetch(path)

        self.get.side_effect = blocked
        with ThreadPoolExecutor(max_workers=8) as pool:
            readers = [pool.submit(app.snapshot) for _ in range(8)]
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(self.get.call_count, 1)
            finally:
                release.set()
            stamps = {r.result(timeout=3)["snapshotAt"] for r in readers}
        self.assertEqual(stamps, {app.snapshot()["snapshotAt"]})
        self.assertEqual(self.get.call_count, 4)

    def test_wait_bounded_without_duplicate_loader(self):
        release = threading.Event()

        def blocked(path):
            release.wait(5)
            return self.fetch(path)

        self.get.side_effect = blocked
        try:
            with patch.object(app, "SNAPSHOT_TIMEOUT", 0.01):
                self.assertEqual(self.request("/api/snapshot")[0], 504)
                with self.assertRaises(FutureTimeout):
                    app.snapshot()
        finally:
            release.set()
        self.assertEqual(app.snapshot()["warnings"], [])
        self.assertEqual(self.get.call_count, 4)

    def test_failures_are_shared_but_not_permanent(self):
        with patch.dict(self.responses, {ACTIVE: TimeoutError()}):
            for _ in range(3):
                self.assertEqual(self.request("/api/snapshot")[0], 502)
            self.assertEqual(self.get.call_count, 2)
        self.cache.expires = 0
        self.assertEqual(self.request("/api/snapshot")[0], 200)

    def test_all_routes_require_owner(self):
        for path in (*app.STATIC_FILES, "/health", "/api/snapshot", "/api/snapshot?x=1"):
            self.assertEqual(self.request(path, owner=False)[0], 403)
        self.assertEqual(self.request("/api/config", owner=False, body=b"{}")[0], 403)
        self.get.assert_not_called()
        self.assertFalse(self.config.exists())
        for path in (*app.STATIC_FILES, "/app.js?v=2", "/health"):
            self.assertEqual(self.request(path)[0], 200)
        self.assertEqual(self.request("/../server/server.py")[0], 404)

    def test_whois_fails_closed(self):
        self.patch(app, "OWNER_ID", "123")
        ok = {"UserProfile": {"ID": 123}, "Node": {"User": "123"}}
        for identity, rc, allowed in [(ok, 0, True), (ok, 1, False), (None, 0, False),
                                      ({**ok, "Node": None}, 0, False), ({**ok, "UserProfile": {"ID": 42}}, 0, False),
                                      ({**ok, "Node": {"User": 123, "Tags": ["tag"]}}, 0, False)]:
            with patch.object(subprocess, "run", return_value=Mock(stdout=json.dumps(identity), returncode=rc)):
                self.assertEqual(app.owner_allowed("127.0.0.1", 80), allowed)

    def test_config_is_private_atomic_and_visible_on_cached_snapshot(self):
        original = app.snapshot()
        app.save_config({"sleepProject": "night"})
        code, data = self.request("/api/config", body=b'{"lifeProject":"new"}')
        self.assertEqual(code, 200)
        self.assertEqual(data["config"], {**app.DEFAULT_CONFIG, "lifeProject": "new", "sleepProject": "night"})
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.assertEqual(app.snapshot()["config"], data["config"])
        self.assertEqual(app.snapshot()["snapshotAt"], original["snapshotAt"])
        self.assertEqual(self.get.call_count, 4)
        with patch.object(app.os, "replace", side_effect=OSError("secret")):
            code, error = self.request("/api/config", body=b'{"lifeProject":"other"}')
            self.assertEqual(code, 500)
            self.assertNotIn("secret", error["error"])
        self.assertEqual(list(self.config.parent.iterdir()), [self.config])
        self.assertEqual(app.load_config(), data["config"])

    def test_config_rejects_invalid_input_and_filters_legacy_keys(self):
        for body in (b'{}', b'[]', b'{', b'{"unknown":"secret"}', b'{"lifeProject":5}', b'{"lifeProject":null}'):
            self.assertEqual(self.request("/api/config", body=body)[0], 400)
        for length in (-1, 500000, 20, "x"):
            self.assertEqual(self.request("/api/config", body=b"{}", length=length)[0], 400)
        self.assertEqual(self.request("/api/config", body=b"{}", mime="text/plain")[0], 415)
        self.assertFalse(self.config.exists())
        self.config.parent.mkdir()
        self.config.write_text('{"token":"secret", "sleepProject":"bed"}', encoding="utf-8")
        self.assertEqual(app.snapshot()["config"], {**app.DEFAULT_CONFIG, "sleepProject": "bed"})
        self.config.write_text('[]', encoding="utf-8")
        self.assertEqual(app.snapshot()["config"], app.DEFAULT_CONFIG)
        self.assertEqual(len(app.snapshot()["warnings"]), 1)
        self.assertEqual(len(app.snapshot()["warnings"]), 1)

    def test_no_usable_source_is_an_error(self):
        self.responses[ACTIVE] = []
        self.responses[ARCHIVED] = OSError()
        self.assertEqual(self.request("/api/snapshot")[0], 502)
        self.responses[ARCHIVED] = []
        self.responses["/status"] = {"todayStr": DAY, "taskCount": 1}
        self.cache.expires = 0
        self.assertEqual(self.request("/api/snapshot")[0], 502)

    def test_status_only_current_task_is_minimal(self):
        self.responses["/status"] = {"todayStr": DAY, "currentTask": task("moved", 50)}
        data = app.snapshot()
        self.assertEqual(data["currentTask"], {"id": "moved", "title": "item moved"})
        self.assertEqual(data["currentTaskId"], "moved")
        self.assertTrue(data["warnings"])
        self.assertNotIn("secret", json.dumps(data))

    def test_gzip_negotiation(self):
        for preference, zipped in [("gzip, deflate, br", True), ("gzip;q=0", False), ("", False)]:
            handler = object.__new__(app.Handler)
            handler.headers = {"Accept-Encoding": preference}
            handler.send_response = Mock()
            handler.send_header = Mock()
            handler.end_headers = Mock()
            handler.wfile = io.BytesIO()
            body = b"a" * 8192
            handler._send(200, body, "application/json")
            encoded = handler.wfile.getvalue()
            headers = dict(call.args for call in handler.send_header.call_args_list)
            self.assertEqual(headers.get("Content-Encoding"), "gzip" if zipped else None)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(headers["Content-Length"], str(len(encoded)))
            self.assertEqual(gzip.decompress(encoded) if zipped else encoded, body)

    def test_rest_byte_limit_truncation_timeout_and_redirect(self):
        token_file = Mock()
        token_file.read_text.return_value = "synthetic"
        self.patch(app, "SP_TOKEN_FILE", token_file)
        self.patch(app, "MAX_REST_BYTES", 8)
        with patch.object(app.REST, "open") as opener:
            response = opener.return_value.__enter__.return_value
            response.length = 0
            response.read1.side_effect = [b"[", b"]", b""]
            self.assertEqual(real_sp_get("/status"), [])
            self.assertEqual(opener.call_args.kwargs["timeout"], app.REST_TIMEOUT)
            response.read1.side_effect = [b"[123456789]", b""]
            with self.assertRaises(ValueError):
                real_sp_get("/status")
            response.length = 3
            response.read1.side_effect = [b"[]", b""]
            with self.assertRaises(ValueError):
                real_sp_get("/status")
            response.length = 0
            response.read1.side_effect = [b"[]", b""]
            with patch.object(app.time, "monotonic", side_effect=[0, app.REST_TIMEOUT + 1]):
                with self.assertRaises(ValueError):
                    real_sp_get("/status")
            self.assertIsNone(app.NoRedirect().redirect_request(None))


if __name__ == "__main__":
    unittest.main()
