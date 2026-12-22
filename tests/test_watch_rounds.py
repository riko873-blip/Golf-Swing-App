"""Watch endpoint tests. Run:  python3 -m unittest discover tests"""
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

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
        for k, v in [("par", 9), ("score", -1), ("score", True), ("putts", 6), ("pen", 99), ("fw", "z"), ("fw", [])]:
            bad.append(a_round(holes=[{**hole, k: v}] * 9))
        for b in bad:
            self.assertEqual(self.call("POST", "watch/rounds", body=b)[0], 400, b)
        self.assertEqual(self.call("GET", "rounds", APP)[1]["rounds"], [])

    def test_shots_are_saved_without_positions(self):
        self.call("POST", "watch/rounds", body=a_round(shots=[{"h": 9, "c": "7I", "y": 152, "m": 1, "la": 51.07}]))
        self.assertEqual(self.call("GET", "rounds/w1766420000", APP)[1]["shots"],
                         [{"hole": 9, "club": "7I", "yds": 152, "mishit": True}])
        ok = {"h": 1, "c": "D", "y": 240}
        for bad in ("x", [1], [ok] * 151, [{**ok, "h": 10}], [{**ok, "c": "2I"}], [{**ok, "c": []}], [{**ok, "y": 0}], [{**ok, "m": 2}]):
            self.assertEqual(self.call("POST", "watch/rounds", body=a_round(shots=bad))[0], 400, bad)

    def test_unplayed_holes_are_allowed(self):
        r = a_round()
        r["holes"][8] = {"par": 4, "score": 0, "putts": 0, "pen": 0, "fw": ""}
        self.assertEqual(self.call("POST", "watch/rounds", body=r)[0], 200)

    def course(self, n=18, **kw):
        return {"courseId": "abc-1", "course": "Test Links", "place": "Regina", "tees": "White", "rating": 70.1, "slope": 121,
                "holes": [{"par": 4, "yds": 300 + i, "hcp": i + 1} for i in range(n)], **kw}

    def test_course_goes_to_the_watch_and_comes_back_with_the_round(self):
        self.assertEqual(self.call("PUT", "watch-courses", APP, self.course()), (200, {"ok": True}))
        got = self.call("GET", "watch/courses")[1]["courses"]
        self.assertEqual((len(got), got[0]["n"], got[0]["t"], got[0]["yds"][17]), (1, "Test Links", "White", 317))
        holes = [dict(a_round()["holes"][0]) for _ in range(18)]
        self.call("POST", "watch/rounds", body=a_round(cid=got[0]["cid"], holes=holes))
        rec = self.call("GET", "rounds/w1766420000", APP)[1]
        self.assertEqual((rec["course"], rec["courseId"], rec["tees"], rec["rating"], rec["slope"]),
                         ("Test Links", "abc-1", "White", 70.1, 121))
        self.assertEqual((rec["holes"][9]["yds"], rec["holes"][9]["hcp"]), (309, 10))

    def test_back_nine_gets_its_own_yardages_and_no_18_hole_rating(self):
        self.call("PUT", "watch-courses", APP, self.course())
        cid = self.call("GET", "watch/courses")[1]["courses"][0]["cid"]
        self.call("POST", "watch/rounds", body=a_round(cid=cid, first=10))
        rec = self.call("GET", "rounds/w1766420000", APP)[1]
        self.assertEqual((rec["course"], rec["holes"][0]["yds"], rec.get("rating")), ("Test Links", 309, None))

    def test_round_on_a_course_no_longer_listed_keeps_its_name(self):
        self.call("POST", "watch/rounds", body=a_round(cid="gone", course="Old Course", tees="Blue"))
        rec = self.call("GET", "rounds/w1766420000", APP)[1]
        self.assertEqual((rec["course"], rec["tees"]), ("Old Course", "Blue"))

    def test_course_list_limits_and_access(self):
        for i in range(12):
            self.call("PUT", "watch-courses", APP, self.course(courseId="c-%d" % i))
        self.call("PUT", "watch-courses", APP, self.course(courseId="c-5"))
        got = self.call("GET", "watch/courses")[1]["courses"]
        self.assertEqual((len(got), len({c["cid"] for c in got})), (10, 10))
        self.assertEqual(self.call("PUT", "watch-courses", WATCH, self.course())[0], 401)
        self.assertEqual(self.call("GET", "watch/courses", APP)[0], 401)
        for bad in (self.course(7), self.course(course=""), self.course(courseId="../x"), self.course(holes=[1] * 9), []):
            self.assertEqual(self.call("PUT", "watch-courses", APP, bad)[0], 400)
        for first in (1.0, 5, "1", True):
            self.assertEqual(self.call("POST", "watch/rounds", body=a_round(first=first))[0], 400)

    def test_local_scorecard_fills_a_course_without_one(self):
        cid, card = next(iter(g.LOCAL_SCORECARDS.items()))
        for upstream, tees in (({"id": cid, "holes_data": []}, card["tees"]), ({"id": cid, "holes_data": [1], "tees": []}, [])):
            with mock.patch.object(g, "urlopen", lambda *a, **k: io.BytesIO(json.dumps(upstream).encode())):
                self.assertEqual(self.call("GET", "courses/" + cid, APP)[1]["tees"], tees)

    def test_local_scorecards_add_up(self):
        for card in g.LOCAL_SCORECARDS.values():
            for t in card["tees"]:
                self.assertEqual(sum(h["yardages"][t["tee_name"].lower()] for h in card["holes_data"]), t["yardage"])


if __name__ == "__main__":
    unittest.main()
