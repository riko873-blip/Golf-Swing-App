#!/usr/bin/env python3
"""Golf Swing Coach home server.

Serves the web app and stores your swing library (records, photos, videos) so
every device you use sees the same swings. Standard library only: runs on any
Raspberry Pi with Python 3.8+.

    python3 golf_sync_server.py --token YOUR-SECRET --data ~/golf-swings

All /api requests need the header  Authorization: Bearer YOUR-SECRET
"""
import argparse
import hmac
import json
import mimetypes
import os
import re
import shutil
import sys
import tempfile
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
KEY_RE = re.compile(r"^[A-Za-z0-9_:-]{1,200}$")
MAX_BODY = 2 * 1024 ** 3  # 2 GB per upload
LOCK = threading.Lock()

mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/manifest+json", ".webmanifest")


class Store:
    def __init__(self, root):
        self.root = os.path.abspath(os.path.expanduser(root))
        self.swings = os.path.join(self.root, "swings")
        self.blobs = os.path.join(self.root, "blobs")
        self.tomb = os.path.join(self.root, "deleted.json")
        os.makedirs(self.swings, exist_ok=True)
        os.makedirs(self.blobs, exist_ok=True)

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

    def tombstones(self):
        try:
            with open(self.tomb) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def list(self):
        out = []
        blobs_by_swing = {}
        for fname in os.listdir(self.blobs):
            if fname.startswith(".") or fname.endswith(".type"):
                continue
            key = self.key_of(fname)
            blobs_by_swing.setdefault(key.split(":")[0], []).append(key)
        for fname in os.listdir(self.swings):
            if not fname.endswith(".json"):
                continue
            sid = fname[:-5]
            try:
                with open(os.path.join(self.swings, fname)) as f:
                    rec = json.load(f)
            except (OSError, ValueError):
                continue
            out.append({"id": sid, "updatedAt": rec.get("updatedAt") or rec.get("createdAt") or 0,
                        "blobs": blobs_by_swing.get(sid, [])})
        return {"swings": out, "deleted": self.tombstones()}

    def delete_swing(self, sid):
        with LOCK:
            try:
                os.unlink(os.path.join(self.swings, sid + ".json"))
            except FileNotFoundError:
                pass
            prefix = sid + "__"
            for fname in os.listdir(self.blobs):
                if fname.startswith(prefix):
                    os.unlink(os.path.join(self.blobs, fname))
            t = self.tombstones()
            t[sid] = int(time.time() * 1000)
            self._write_atomic(self.tomb, [json.dumps(t).encode()])


class Handler(SimpleHTTPRequestHandler):
    server_version = "GolfSwingCoach/1"
    store: Store = None
    token = ""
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
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS")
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
        if not self.authed():
            return
        p, qs = self.route()
        st = self.store
        if p == ["ping"]:
            return self.send_json({"ok": True})
        if p == ["swings"]:
            return self.send_json(st.list())
        if len(p) == 2 and p[0] == "swings" and ID_RE.match(p[1]):
            path = os.path.join(st.swings, p[1] + ".json")
            if not os.path.exists(path):
                return self.fail(404, "No such swing")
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
            if len(p) == 2 and p[0] == "swings" and ID_RE.match(p[1]):
                data = b"".join(self.body_iter())
                rec = json.loads(data)
                if rec.get("id") != p[1]:
                    return self.fail(400, "Swing id mismatch")
                with LOCK:
                    st._write_atomic(os.path.join(st.swings, p[1] + ".json"), [data])
                    t = st.tombstones()
                    if p[1] in t:
                        del t[p[1]]
                        st._write_atomic(st.tomb, [json.dumps(t).encode()])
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

    def do_DELETE(self):
        if not self.path.startswith("/api/") or not self.authed():
            return None if self.path.startswith("/api/") else self.send_error(405)
        p, _ = self.route()
        st = self.store
        if len(p) == 2 and p[0] == "swings" and ID_RE.match(p[1]):
            st.delete_swing(p[1])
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
    ap.add_argument("--allow-origin", action="append", default=None,
                    help="extra web origins allowed to sync (default: https://riko873-blip.github.io)")
    a = ap.parse_args()
    if not a.token or len(a.token) < 8:
        sys.exit("Set an access code of 8+ characters with --token or GSC_TOKEN.")
    Handler.store = Store(a.data)
    Handler.token = a.token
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
