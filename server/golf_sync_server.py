#!/usr/bin/env python3
"""Golf Swing Coach home server.

Serves the web app and stores your swing library (records, photos, videos) and
golf rounds so every device you use sees the same data. Standard library only:
runs on any Raspberry Pi with Python 3.8+. Reading scorecard photos is optional
and needs the Anthropic SDK plus an API key (see scorecard.py).

    python3 golf_sync_server.py --token YOUR-SECRET --data ~/golf-swings

All /api requests need the header  Authorization: Bearer YOUR-SECRET

A Garmin watch can add finished rounds with POST /api/watch/rounds, using its
own code (--watch-token), and read the courses you sent to it from the app with
GET /api/watch/courses. That code cannot read or change anything else.
"""
import argparse
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import shutil
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlencode, urlparse
from urllib.request import Request, urlopen

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scorecard  # noqa: E402  (reads scorecard photos with Claude)

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
KEY_RE = re.compile(r"^[A-Za-z0-9_:-]{1,200}$")
MAX_BODY = 2 * 1024 ** 3  # 2 GB per upload
MAX_IMAGE = 15 * 1024 ** 2
MAX_WATCH_BODY = 32 * 1024
MAX_WATCH_COURSES = 10
WATCH_ID_RE = re.compile(r"w[0-9]{9,11}")
# Course search and scorecards: OpenGolfAPI (free, no key; data ODbL, OpenStreetMap contributors)
COURSE_API = os.environ.get("GSC_COURSE_API", "https://api.opengolfapi.org/api/v1/courses")
COURSE_ID_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
LOCK = threading.Lock()
# Scorecards copied from the courses' own cards, for courses OpenGolfAPI lists without one
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "local_scorecards.json")) as _f:
    LOCAL_SCORECARDS = json.load(_f)

mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/manifest+json", ".webmanifest")


KINDS = ("swings", "rounds")


class Store:
    """Records (one JSON file each) for swings and golf rounds, plus binary
    blobs keyed "<record id>:<name>"."""

    def __init__(self, root):
        self.root = os.path.abspath(os.path.expanduser(root))
        self.dirs = {k: os.path.join(self.root, k) for k in KINDS}
        self.swings = self.dirs["swings"]
        self.blobs = os.path.join(self.root, "blobs")
        for d in list(self.dirs.values()) + [self.blobs]:
            os.makedirs(d, exist_ok=True)

    def tomb_path(self, kind):
        return os.path.join(self.root, "deleted.json" if kind == "swings" else "deleted-%s.json" % kind)

    def record_path(self, kind, rid):
        return os.path.join(self.dirs[kind], rid + ".json")

    def blob_path(self, key):
        return os.path.join(self.blobs, key.replace(":", "__"))

    @staticmethod
    def key_of(fname):
        return fname.replace("__", ":")

    def _write_atomic(self, path, data_iter):
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".up-")
        try:
            with os.fdopen(fd, "wb") as f:
                for chunk in data_iter:
                    f.write(chunk)
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    def tombstones(self, kind="swings"):
        try:
            with open(self.tomb_path(kind)) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def list(self, kind="swings"):
        out = []
        blobs_by_id = {}
        for fname in os.listdir(self.blobs):
            if fname.startswith(".") or fname.endswith(".type"):
                continue
            key = self.key_of(fname)
            blobs_by_id.setdefault(key.split(":")[0], []).append(key)
        for fname in os.listdir(self.dirs[kind]):
            if not fname.endswith(".json"):
                continue
            rid = fname[:-5]
            try:
                with open(os.path.join(self.dirs[kind], fname)) as f:
                    rec = json.load(f)
            except (OSError, ValueError):
                continue
            out.append({"id": rid, "updatedAt": rec.get("updatedAt") or rec.get("createdAt") or 0,
                        "blobs": blobs_by_id.get(rid, [])})
        return {kind: out, "deleted": self.tombstones(kind)}

    def put(self, kind, rid, data):
        with LOCK:
            self._write_atomic(self.record_path(kind, rid), [data])
            t = self.tombstones(kind)
            if rid in t:
                del t[rid]
                self._write_atomic(self.tomb_path(kind), [json.dumps(t).encode()])

    def watch_courses(self):
        try:
            with open(os.path.join(self.root, "watch-courses.json")) as f:
                return json.load(f)
        except (OSError, ValueError):
            return []

    def add_watch_course(self, course):
        """Newest first; sending the same course and tee again replaces it."""
        with LOCK:
            rest = [c for c in self.watch_courses() if c["cid"] != course["cid"]]
            data = json.dumps(([course] + rest)[:MAX_WATCH_COURSES]).encode()
            self._write_atomic(os.path.join(self.root, "watch-courses.json"), [data])

    def add_new(self, kind, rid, data):
        """Save a record only if this id was never used. Returns False if it
        exists or was deleted, so a repeat send cannot undo later edits."""
        with LOCK:
            if os.path.exists(self.record_path(kind, rid)) or rid in self.tombstones(kind):
                return False
            self._write_atomic(self.record_path(kind, rid), [data])
            return True

    def delete(self, kind, rid):
        with LOCK:
            try:
                os.unlink(self.record_path(kind, rid))
            except FileNotFoundError:
                pass
            prefix = rid + "__"
            for fname in os.listdir(self.blobs):
                if fname.startswith(prefix):
                    os.unlink(os.path.join(self.blobs, fname))
            t = self.tombstones(kind)
            t[rid] = int(time.time() * 1000)
            self._write_atomic(self.tomb_path(kind), [json.dumps(t).encode()])


def _whole(v, lo, hi, what):
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
        raise ValueError("Bad value for " + what)
    return v


def _text(v, limit):
    return " ".join(v.split())[:limit] if isinstance(v, str) else ""


def _number(v, lo, hi):
    ok = isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi
    return v if ok else None


WATCH_CLUBS = ("D", "3W", "3H", "4I", "5I", "6I", "7I", "8I", "9I", "PW", "50", "54", "58")


def shots_from_watch(shots, holes):
    """Measured shots: hole, club, yards and whether it was a mishit. No positions."""
    if not isinstance(shots, list) or len(shots) > 150:
        raise ValueError("Bad shot list")
    out = []
    for s in shots:
        if not isinstance(s, dict) or s.get("c") not in WATCH_CLUBS:
            raise ValueError("Bad shot")
        out.append({"hole": _whole(s.get("h"), 1, holes, "shot hole"), "club": s["c"],
                    "yds": _whole(s.get("y"), 1, 450, "shot yards"), "mishit": bool(_whole(s.get("m", 0), 0, 1, "mishit"))})
    return out


def course_for_watch(d):
    """Check a course and tee sent from the app for use on the watch."""
    if not isinstance(d, dict):
        raise ValueError("Bad course")
    name, course_id, tees = _text(d.get("course"), 80), d.get("courseId"), _text(d.get("tees"), 40)
    if not name:
        raise ValueError("The course needs a name")
    if not isinstance(course_id, str) or not COURSE_ID_RE.match(course_id):
        raise ValueError("Bad course id")
    holes = d.get("holes")
    if not isinstance(holes, list) or len(holes) not in (9, 18) or not all(isinstance(h, dict) for h in holes):
        raise ValueError("A course needs 9 or 18 holes")
    return {"cid": hashlib.sha256(("%s|%s" % (course_id, tees)).encode()).hexdigest()[:12],
            "courseId": course_id, "course": name, "place": _text(d.get("place"), 80), "tees": tees,
            "rating": _number(d.get("rating"), 20, 90), "slope": _number(d.get("slope"), 55, 155),
            "holes": [{"par": _whole(h.get("par"), 3, 6, "par"), "yds": _whole(h.get("yds") or 0, 0, 999, "yards"),
                       "hcp": _whole(h.get("hcp") or 0, 0, 18, "handicap")} for h in holes]}


def round_from_watch(d, courses=()):
    """Check a round sent by the watch and turn it into an app round record,
    with the details of its course if it is one of `courses`.
    Raises ValueError if anything is out of range."""
    if not isinstance(d, dict) or d.get("v") != 1:
        raise ValueError("Unknown round format")
    rid = d.get("id")
    if not isinstance(rid, str) or not WATCH_ID_RE.fullmatch(rid):
        raise ValueError("Bad round id")
    started = _whole(d.get("started"), 1_600_000_000, 4_102_444_800, "started")
    date = d.get("date")
    try:
        if time.strftime("%Y-%m-%d", time.strptime(date, "%Y-%m-%d")) != date:
            raise ValueError
    except (TypeError, ValueError):
        raise ValueError("Bad value for date") from None
    holes = d.get("holes")
    if not isinstance(holes, list) or len(holes) not in (9, 18):
        raise ValueError("A round needs 9 or 18 holes")
    out = []
    for h in holes:
        if not isinstance(h, dict):
            raise ValueError("Bad hole")
        par = _whole(h.get("par"), 3, 6, "par")
        score = _whole(h.get("score"), 0, 30, "score")  # 0 = hole not played
        putts = _whole(h.get("putts"), 0, 15, "putts")
        pen = _whole(h.get("pen"), 0, 15, "penalties")
        fw = h.get("fw", "")
        if fw not in ("", "y", "n"):
            raise ValueError("Bad value for fairway")
        if putts + pen > score:
            raise ValueError("Putts and penalties do not fit the score")
        out.append({"par": par, "score": score, "putts": putts, "sz": "", "down": "",
                    "pen": pen, "fw": fw if score and par > 3 else ""})
    first = _whole(d.get("first", 1), 1, 10, "first hole")  # 10 when only the back nine was played
    if first not in (1, 10):
        raise ValueError("Bad value for first hole")
    rec = {"id": rid, "createdAt": started * 1000, "updatedAt": int(time.time() * 1000), "date": date,
           "course": _text(d.get("course"), 80), "tees": _text(d.get("tees"), 40), "holes": out,
           "status": "done", "source": "watch", "gear": 1}
    if "shots" in d:
        rec["shots"] = shots_from_watch(d["shots"], len(out))
    c = next((c for c in courses if c["cid"] == d.get("cid")), None)
    part = c["holes"][first - 1:first - 1 + len(out)] if c else []
    if c and len(part) == len(out):
        rec.update({k: c[k] for k in ("course", "courseId", "place", "tees")})
        if len(out) == len(c["holes"]):  # rating and slope are for the whole course
            rec.update(rating=c["rating"], slope=c["slope"])
        for hole, known in zip(out, part):
            hole.update(yds=known["yds"], hcp=known["hcp"])
    return rec


JOBS = {}
SCORECARD_SLOT = threading.Lock()


def start_scorecard_job(image, ctype):
    jid = secrets.token_urlsafe(8)
    now = time.time()
    for k in [k for k, v in JOBS.items() if now - v["t"] > 3600]:
        JOBS.pop(k, None)
    JOBS[jid] = {"status": "working", "t": now}

    def run():
        try:
            JOBS[jid] = {"status": "done", "t": now, "result": scorecard.read(image, ctype)}
        except (scorecard.NotSetUp, scorecard.ReadError) as e:
            JOBS[jid] = {"status": "error", "t": now, "error": str(e)}
        except Exception as e:  # network trouble, API errors
            sys.stderr.write("scorecard read failed: %r\n" % (e,))
            JOBS[jid] = {"status": "error", "t": now,
                         "error": "Could not read the scorecard right now (%s). You can enter the scores by hand." % type(e).__name__}

    def worker():
        with SCORECARD_SLOT:  # one reading at a time keeps the Pi responsive
            run()

    threading.Thread(target=worker, daemon=True).start()
    return jid


class Handler(SimpleHTTPRequestHandler):
    server_version = "GolfSwingCoach/1"
    store: Store = None
    token = ""
    watch_token = ""
    origins = set()

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=self.app_dir, **kw)

    # ---- helpers
    def cors(self):
        origin = self.headers.get("Origin")
        if origin and ("*" in self.origins or origin in self.origins):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Max-Age", "600")

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.cors()
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def fail(self, code, msg):
        self.send_json({"error": msg}, code)

    def authed(self):
        got = self.headers.get("Authorization", "")
        ok = got.startswith("Bearer ") and hmac.compare_digest(got[7:].encode(), self.token.encode())
        if not ok:
            self.fail(401, "Wrong or missing access code")
        return ok

    def watch_authed(self):
        got = self.headers.get("Authorization", "")
        ok = bool(self.watch_token) and got.startswith("Bearer ") and hmac.compare_digest(
            got[7:].encode(), self.watch_token.encode())
        if not ok:
            self.fail(401, "Wrong or missing watch code")
        return ok

    def add_watch_round(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if not 0 < n <= MAX_WATCH_BODY:
            return self.fail(400, "Send one round")
        try:
            rec = round_from_watch(json.loads(self.rfile.read(n)), self.store.watch_courses())
        except (ValueError, RecursionError) as e:
            return self.fail(400, str(e))
        added = self.store.add_new("rounds", rec["id"], json.dumps(rec).encode())
        return self.send_json({"ok": True, "added": added})

    def body_iter(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("Upload too large")
        while n > 0:
            chunk = self.rfile.read(min(1 << 20, n))
            if not chunk:
                break
            n -= len(chunk)
            yield chunk

    def route(self):
        u = urlparse(self.path)
        parts = [unquote(p) for p in u.path.split("/") if p]
        return parts[1:], parse_qs(u.query)

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/ping"):
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    # ---- verbs
    def do_OPTIONS(self):
        if not self.path.startswith("/api/"):
            return self.send_error(405)
        self.send_response(204)
        self.end_headers()

    def static_allowed(self):
        segs = [s for s in urlparse(self.path).path.split("/") if s]
        # never serve the git folder, dotfiles or the server code itself
        return not any(s.startswith(".") for s in segs) and (not segs or segs[0] != "server")

    def do_HEAD(self):
        if self.path.startswith("/api/") or not self.static_allowed():
            return self.send_error(404)
        return super().do_HEAD()

    def do_GET(self):
        if not self.path.startswith("/api/"):
            if not self.static_allowed():
                return self.send_error(404)
            return super().do_GET()
        p, qs = self.route()
        if p == ["watch", "courses"]:
            if self.watch_authed():  # short keys and flat lists keep it small for the watch
                self.send_json({"courses": [
                    {"cid": c["cid"], "n": c["course"], "t": c["tees"],
                     **{k: [h[k] for h in c["holes"]] for k in ("par", "yds", "hcp")}}
                    for c in self.store.watch_courses()]})
            return
        if not self.authed():
            return
        st = self.store
        if p == ["ping"]:
            return self.send_json({"ok": True})
        if len(p) == 2 and p[0] == "scorecard":
            job = JOBS.get(p[1])
            if not job:
                return self.fail(404, "That reading has expired. Take the photo again.")
            return self.send_json(job)
        if p[:1] == ["courses"]:
            return self.course_proxy(p, qs)
        if len(p) == 1 and p[0] in KINDS:
            return self.send_json(st.list(p[0]))
        if len(p) == 2 and p[0] in KINDS and ID_RE.match(p[1]):
            path = st.record_path(p[0], p[1])
            if not os.path.exists(path):
                return self.fail(404, "No such record")
            return self.send_file(path, "application/json")
        if len(p) == 2 and p[0] == "blobs" and KEY_RE.match(p[1]):
            path = st.blob_path(p[1])
            if not os.path.exists(path):
                return self.fail(404, "No such file")
            ctype = "application/octet-stream"
            if os.path.exists(path + ".type"):
                with open(path + ".type") as f:
                    ctype = f.read().strip() or ctype
            return self.send_file(path, ctype)
        self.fail(404, "Not found")

    def course_proxy(self, p, qs):
        """Forward course search / detail to OpenGolfAPI (so phones need no CORS)."""
        if p == ["courses", "search"]:
            one = lambda k: (qs.get(k) or [""])[0].strip()
            params = {"limit": "50"}
            q = one("q")[:80]
            if q:
                params["q"] = q
            if re.match(r"^[A-Z]{2}$", one("state")):
                params["state"] = one("state")
            num = re.compile(r"^-?\d{1,3}(\.\d{1,6})?$")
            if num.match(one("lat")) and num.match(one("lng")):
                params.update(lat=one("lat"), lng=one("lng"), radius_mi=one("radius_mi") if one("radius_mi").isdigit() else "30")
            elif len(q) < 2:
                return self.fail(400, "Type at least 2 letters")
            url = "%s/search?%s" % (COURSE_API, urlencode(params))
        elif len(p) == 2 and COURSE_ID_RE.match(p[1]):
            url = "%s/%s" % (COURSE_API, quote(p[1]))
        else:
            return self.fail(404, "Not found")
        try:
            req = Request(url, headers={"Accept": "application/json", "User-Agent": "GolfSwingCoach/1"})
            with urlopen(req, timeout=20) as r:
                body = r.read(5 * 1024 ** 2)
            course = json.loads(body)
            card = LOCAL_SCORECARDS.get(p[1]) if len(p) == 2 else None
            if card and isinstance(course, dict) and not course.get("holes_data"):
                body = json.dumps({**course, **card}).encode()
        except Exception as e:
            sys.stderr.write("course lookup failed: %r\n" % (e,))
            return self.fail(502, "Course search is not available right now")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype):
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile, 1 << 20)

    def do_PUT(self):
        if not self.path.startswith("/api/") or not self.authed():
            return None if self.path.startswith("/api/") else self.send_error(405)
        p, _ = self.route()
        st = self.store
        try:
            if len(p) == 2 and p[0] in KINDS and ID_RE.match(p[1]):
                data = b"".join(self.body_iter())
                rec = json.loads(data)
                if rec.get("id") != p[1]:
                    return self.fail(400, "Record id mismatch")
                st.put(p[0], p[1], data)
                return self.send_json({"ok": True})
            if p == ["watch-courses"]:
                if int(self.headers.get("Content-Length") or 0) > MAX_WATCH_BODY:
                    return self.fail(400, "Send one course")
                st.add_watch_course(course_for_watch(json.loads(b"".join(self.body_iter()))))
                return self.send_json({"ok": True})
            if len(p) == 2 and p[0] == "blobs" and KEY_RE.match(p[1]):
                path = st.blob_path(p[1])
                st._write_atomic(path, self.body_iter())
                with open(path + ".type", "w") as f:
                    f.write(self.headers.get("Content-Type", "application/octet-stream"))
                return self.send_json({"ok": True})
        except ValueError as e:
            return self.fail(400, str(e))
        self.fail(404, "Not found")

    def do_POST(self):
        if not self.path.startswith("/api/"):
            return self.send_error(405)
        p, _ = self.route()
        if p == ["watch", "rounds"]:  # the watch has its own, add-only code
            return self.add_watch_round() if self.watch_authed() else None
        if not self.authed():
            return None
        if p == ["scorecard"]:
            n = int(self.headers.get("Content-Length") or 0)
            if not 0 < n <= MAX_IMAGE:
                return self.fail(400, "Send one photo under 15 MB")
            image = self.rfile.read(n)
            ctype = (self.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip()
            # Reading can take minutes on a Pi, so it runs in the background and the app polls.
            return self.send_json({"job": start_scorecard_job(image, ctype)})
        self.fail(404, "Not found")

    def do_DELETE(self):
        if not self.path.startswith("/api/") or not self.authed():
            return None if self.path.startswith("/api/") else self.send_error(405)
        p, _ = self.route()
        st = self.store
        if len(p) == 2 and p[0] in KINDS and ID_RE.match(p[1]):
            st.delete(p[0], p[1])
            return self.send_json({"ok": True})
        if len(p) == 2 and p[0] == "blobs" and KEY_RE.match(p[1]):
            path = st.blob_path(p[1])
            for x in (path, path + ".type"):
                try:
                    os.unlink(x)
                except FileNotFoundError:
                    pass
            return self.send_json({"ok": True})
        self.fail(404, "Not found")


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=int(os.environ.get("GSC_PORT", 8787)))
    ap.add_argument("--host", default=os.environ.get("GSC_HOST", "0.0.0.0"))
    ap.add_argument("--data", default=os.environ.get("GSC_DATA", "~/golf-swings"))
    ap.add_argument("--app", default=os.environ.get("GSC_APP", os.path.dirname(here)), help="folder with index.html")
    ap.add_argument("--token", default=os.environ.get("GSC_TOKEN"), help="access code the app must send")
    ap.add_argument("--watch-token", default=os.environ.get("GSC_WATCH_TOKEN"),
                    help="separate code that lets a watch add rounds and read its courses, nothing else (optional)")
    ap.add_argument("--allow-origin", action="append", default=None,
                    help="extra web origins allowed to sync (default: https://riko873-blip.github.io)")
    a = ap.parse_args()
    if not a.token or len(a.token) < 8:
        sys.exit("Set an access code of 8+ characters with --token or GSC_TOKEN.")
    if a.watch_token and (len(a.watch_token) < 16 or a.watch_token == a.token):
        sys.exit("The watch code must be 16+ characters and different from the access code.")
    Handler.store = Store(a.data)
    Handler.token = a.token
    Handler.watch_token = a.watch_token or ""
    Handler.app_dir = os.path.abspath(a.app)
    Handler.origins = set(a.allow_origin or os.environ.get("GSC_ORIGINS", "https://riko873-blip.github.io").split(","))
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    print(f"Golf Swing Coach server on http://{a.host}:{a.port}  data={Handler.store.root}  app={Handler.app_dir}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
