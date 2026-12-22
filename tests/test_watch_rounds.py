"""Watch endpoint tests. Run:  python3 -m unittest discover tests"""
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "server"))
import golf_sync_server as g  # noqa: E402

APP, WATCH = "app-code-123", "watch-code-1234567890"


def a_round(**kw):
    hole = {"par": 4, "score": 5, "putts": 2, "pen": 0, "fw": "y"}
    return {"v": 1, "id": "w1766420000", "started": 1766420000, "date": "2025-12-22",
            "holes": [dict(hole) for _ in range(9)], **kw}


class WatchRounds(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

        class H(g.Handler):
            store, token, watch_token = g.Store(self.tmp.name), APP, WATCH
            app_dir = self.tmp.name

            def log_message(self, *a):
                pass

        self.H = H
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def call(self, method, path, code=WATCH, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request("http://127.0.0.1:%d/api/%s" % (self.srv.server_port, path), data=data, method=method)
        if code:
            req.add_header("Authorization", "Bearer " + code)
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_round_is_saved_and_visible_to_the_app(self):
        self.assertEqual(self.call("POST", "watch/rounds", body=a_round()), (200, {"ok": True, "added": True}))
        self.assertEqual(self.call("GET", "rounds", APP)[1]["rounds"][0]["id"], "w1766420000")
        rec = self.call("GET", "rounds/w1766420000", APP)[1]
        self.assertEqual((rec["source"], rec["status"], rec["createdAt"]), ("watch", "done", 1766420000000))
        self.assertEqual(rec["holes"][0], {"par": 4, "score": 5, "putts": 2, "sz": "", "down": "", "pen": 0, "fw": "y"})

    def test_repeat_send_keeps_edits_and_deletions(self):
        self.call("POST", "watch/rounds", body=a_round())
        self.call("PUT", "rounds/w1766420000", APP, {"id": "w1766420000", "course": "Edited"})
        self.assertEqual(self.call("POST", "watch/rounds", body=a_round()), (200, {"ok": True, "added": False}))
        self.assertEqual(self.call("GET", "rounds/w1766420000", APP)[1]["course"], "Edited")
        self.call("DELETE", "rounds/w1766420000", APP)
        self.assertEqual(self.call("POST", "watch/rounds", body=a_round())[1]["added"], False)
        self.assertEqual(self.call("GET", "rounds/w1766420000", APP)[0], 404)

    def test_watch_code_can_only_add(self):
        self.call("POST", "watch/rounds", body=a_round())
        for method, path in [("GET", "ping"), ("GET", "rounds"), ("GET", "swings"), ("GET", "rounds/w1766420000"),
                             ("PUT", "rounds/x"), ("DELETE", "rounds/w1766420000"), ("POST", "scorecard")]:
            self.assertEqual(self.call(method, path, body={} if method in ("PUT", "POST") else None)[0], 401, (method, path))
        self.assertEqual(self.call("GET", "rounds/w1766420000", APP)[0], 200)

    def test_wrong_code_and_endpoint_off(self):
        for code in (None, "nope", APP):
            self.assertEqual(self.call("POST", "watch/rounds", code, a_round())[0], 401)
        self.H.watch_token = ""
        for code in (WATCH, "", None):
            self.assertEqual(self.call("POST", "watch/rounds", code, a_round())[0], 401)

    def test_bad_rounds_are_refused(self):
        hole = a_round()["holes"][0]
        bad = [[], a_round(v=2), a_round(id="../x"), a_round(id="w1766420000\n"), a_round(date="2025-13-01"), a_round(date=None),
               a_round(started="x"), a_round(holes=[]), a_round(holes=[hole] * 10), a_round(holes=[1] * 9)]
        for k, v in [("par", 9), ("score", -1), ("score", True), ("putts", 5), ("pen", 99), ("fw", "z"), ("fw", [])]:
            bad.append(a_round(holes=[{**hole, k: v}] * 9))
        for b in bad:
            self.assertEqual(self.call("POST", "watch/rounds", body=b)[0], 400, b)
        self.assertEqual(self.call("GET", "rounds", APP)[1]["rounds"], [])

    def test_unplayed_holes_are_allowed(self):
        r = a_round()
        r["holes"][8] = {"par": 4, "score": 0, "putts": 0, "pen": 0, "fw": ""}
        self.assertEqual(self.call("POST", "watch/rounds", body=r)[0], 200)


if __name__ == "__main__":
    unittest.main()
