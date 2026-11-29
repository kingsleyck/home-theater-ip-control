"""Serve the theater PWA and inject the HA token from local.json."""
from __future__ import annotations

import io
import json
import re
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, unquote, urlparse, urlsplit
from urllib.request import Request, urlopen

import onkyo_osd

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
LOCAL_FILE = REPO / "local.json"
PORT_DEFAULT = 8765
STATIC_SUFFIXES = {".html", ".js", ".css", ".json", ".webmanifest", ".svg", ".png"}
MEDIA_MAX = 2 * 1024 * 1024
ICON_DIR = REPO / "app-icon-cache"
ICON_TTL = 7 * 24 * 3600
LOOKUP_GAP = 3.0
LOOKUP_BACKOFF = 60.0
BUNDLE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,200}$")
_icon_lock = threading.Lock()
_icon_next = 0.0
_icon_pause_until = 0.0


def load_local() -> dict:
    if not LOCAL_FILE.exists():
        return {}
    return json.loads(LOCAL_FILE.read_text(encoding="utf-8"))


LOCAL = load_local()
HA_URL = str(LOCAL.get("haUrl") or "").rstrip("/")
TOKEN = str(LOCAL.get("token") or "").strip()
LISTEN = str(LOCAL.get("listen") or "0.0.0.0")
PORT = int(LOCAL.get("port") or PORT_DEFAULT)
PUBLIC_URL = str(LOCAL.get("publicUrl") or "").rstrip("/")


def bundle_id_ok(value: str) -> bool:
    return bool(BUNDLE_ID.fullmatch(value or ""))


def request_path(raw: str) -> str:
    return raw.split("#", 1)[0].split("?", 1)[0]


def static_allowed(path: str) -> bool:
    if path in ("/", "/index.html"):
        return True
    return Path(path).suffix.lower() in STATIC_SUFFIXES


def media_src_ok(src: str) -> bool:
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in src):
        return False
    return src.startswith("/api/") and ".." not in src and not src.startswith("//")


def media_type_ok(ctype: str) -> bool:
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in ctype):
        return False
    return ctype.split(";", 1)[0].strip().lower().startswith("image/")


def artwork_host_ok(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return host == "mzstatic.com" or host.endswith(".mzstatic.com")


def _icon_meta(bundle: str) -> dict | None:
    meta = ICON_DIR / (bundle + ".json")
    if not meta.is_file():
        return None
    try:
        info = json.loads(meta.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if time.time() - float(info.get("at") or 0) > ICON_TTL:
        return None
    return info


def _write_atomic(path: Path, body: bytes) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(body)
    tmp.replace(path)


def _store_icon(bundle: str, info: dict, body: bytes | None = None) -> None:
    ICON_DIR.mkdir(exist_ok=True)
    if body is not None:
        _write_atomic(ICON_DIR / (bundle + ".bin"), body)
    _write_atomic(ICON_DIR / (bundle + ".json"), json.dumps(info).encode("utf-8"))


def _icon_result(bundle: str):
    cached = _icon_meta(bundle)
    if cached and cached.get("miss"):
        return "miss", None, None
    if cached and not cached.get("miss"):
        path = ICON_DIR / (bundle + ".bin")
        if path.is_file():
            return "hit", path.read_bytes(), cached.get("type") or "image/jpeg"
    return None


def _lookup_artwork(bundle: str):
    """Return ('hit', bytes, ctype), ('miss', None, None), or ('backoff', None, None)."""
    lookup = f"https://itunes.apple.com/lookup?bundleId={quote(bundle)}&country=us"
    req = Request(lookup, headers={"User-Agent": "home-theater-ip-control"})
    try:
        with urlopen(req, timeout=15) as resp:
            if resp.status in (403, 429):
                return "backoff", None, None
            payload = json.loads(resp.read().decode("utf-8", "replace"))
    except HTTPError as exc:
        if exc.code in (403, 429):
            return "backoff", None, None
        return "miss", None, None
    except (OSError, ValueError):
        return "miss", None, None
    results = payload.get("results") or []
    if not results:
        return "miss", None, None
    art = str(results[0].get("artworkUrl512") or "")
    if not artwork_host_ok(art):
        return "miss", None, None
    art_req = Request(art, headers={"User-Agent": "home-theater-ip-control"})
    try:
        with urlopen(art_req, timeout=15) as resp:
            if resp.status in (403, 429):
                return "backoff", None, None
            ctype = resp.headers.get("Content-Type") or "image/jpeg"
            if not ctype.startswith("image/"):
                return "miss", None, None
            return "hit", resp.read(), ctype.split(";")[0]
    except HTTPError as exc:
        if exc.code in (403, 429):
            return "backoff", None, None
        return "miss", None, None
    except OSError:
        return "miss", None, None


def fetch_app_icon(bundle: str):
    """Cached App Store icon. Lookups are spaced, and the lock stays off the network."""
    global _icon_next, _icon_pause_until
    if not bundle_id_ok(bundle):
        return "bad", None, None
    cached = _icon_result(bundle)
    if cached is not None:
        return cached
    wait = 0.0
    with _icon_lock:
        cached = _icon_result(bundle)
        if cached is not None:
            return cached
        now = time.time()
        if now < _icon_pause_until:
            return "backoff", None, None
        wait = max(0.0, _icon_next - now)
        _icon_next = now + wait + LOOKUP_GAP
    if wait > 0:
        time.sleep(wait)
    status, body, ctype = _lookup_artwork(bundle)
    with _icon_lock:
        if status == "backoff":
            _icon_pause_until = time.time() + LOOKUP_BACKOFF
            return "backoff", None, None
        if status == "hit" and body:
            _store_icon(bundle, {"at": time.time(), "miss": False, "type": ctype}, body)
            return "hit", body, ctype
        _store_icon(bundle, {"at": time.time(), "miss": True})
        return "miss", None, None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        out = sys.stdout
        if out is None:
            return
        out.write(f"{self.address_string()} - {fmt % args}\n")
        out.flush()

    def end_headers(self) -> None:
        path = request_path(self.path)
        query = parse_qs(urlparse(self.path).query)
        versioned = "v" in query and path.endswith((".js", ".css", ".webmanifest", ".json"))
        if path in ("/", "/index.html", "/auth.json", "/auth.json/"):
            self.send_header("Cache-Control", "no-store")
        elif versioned:
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        elif path.endswith((".js", ".css", ".webmanifest", ".json")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self) -> None:
        if self._onkyo_osd():
            return
        self.send_error(404)

    def do_HEAD(self) -> None:
        path = request_path(self.path)
        if path.startswith("/app-icon-cache") or not static_allowed(path):
            self.send_error(404)
            return
        super().do_HEAD()

    def _origin_allowed(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is None:
            return True
        host = self.headers.get("Host")
        if not host:
            return False
        try:
            theirs = urlsplit(origin)
            ours = urlsplit("http://" + host)
            their_port = theirs.port
            our_port = ours.port
        except ValueError:
            return False
        their_name = (theirs.hostname or "").lower()
        our_name = (ours.hostname or "").lower()
        return (
            theirs.scheme in ("http", "https")
            and their_name == our_name
            and their_name != ""
            and their_port == our_port
        )

    def _onkyo_osd(self) -> bool:
        path = request_path(self.path)
        if path not in ("/onkyo-osd", "/onkyo-osd/"):
            return False
        if not self._origin_allowed():
            self.send_error(403)
            return True
        qs = parse_qs(urlparse(self.path).query)
        cmd = (qs.get("cmd") or [""])[0]
        try:
            sent = onkyo_osd.send(cmd)
        except ValueError:
            self.send_error(400)
            return True
        except OSError:
            self.send_error(502)
            return True
        body = json.dumps({"ok": True, "cmd": sent}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        super().end_headers()
        self.wfile.write(body)
        return True

    def do_GET(self) -> None:
        path = request_path(self.path)
        if path in ("/onkyo-osd", "/onkyo-osd/"):
            self.send_error(405)
            return
        if path in ("/auth.json", "/auth.json/", "/config.local.js", "/config.local.js/"):
            token = TOKEN
            ha_url = HA_URL
            if path.startswith("/config.local.js"):
                body = (
                    f"window.THEATER_CONFIG.haUrl = {json.dumps(ha_url)};\n"
                    f"window.THEATER_CONFIG.token = {json.dumps(token)};\n"
                ).encode()
                ctype = "application/javascript; charset=utf-8"
            else:
                payload = {"haUrl": ha_url, "token": token}
                if PUBLIC_URL:
                    payload["publicUrl"] = PUBLIC_URL
                body = json.dumps(payload).encode("utf-8")
                ctype = "application/json; charset=utf-8"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            super().end_headers()
            self.wfile.write(body)
            return
        if path in ("/app-icon", "/app-icon/"):
            self._app_icon()
            return
        if path in ("/media-art", "/media-art/"):
            qs = parse_qs(urlparse(self.path).query)
            src = unquote((qs.get("src") or [""])[0])
            if not media_src_ok(src):
                self.send_error(400)
                return
            req = Request(
                HA_URL.rstrip("/") + src,
                headers={"Authorization": "Bearer " + TOKEN},
            )
            try:
                with urlopen(req, timeout=15) as resp:
                    data = resp.read(MEDIA_MAX + 1)
                    ctype = resp.headers.get("Content-Type") or ""
                if len(data) > MEDIA_MAX or not media_type_ok(ctype):
                    self.send_error(502)
                    return
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Cache-Control", "max-age=60")
                self.send_header("Content-Length", str(len(data)))
                super().end_headers()
                self.wfile.write(data)
            except (URLError, HTTPError, TimeoutError, OSError, ValueError):
                self.send_error(502)
            return
        if path.startswith("/app-icon-cache"):
            self.send_error(404)
            return
        if path in ("/qr.svg", "/qr.svg/"):
            try:
                import segno
            except ImportError:
                self.send_error(501)
                return
            target = PUBLIC_URL or f"http://127.0.0.1:{PORT}/"
            buf = io.BytesIO()
            segno.make(target, error="h").save(buf, kind="svg", scale=16, border=4)
            body = buf.getvalue()
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            super().end_headers()
            self.wfile.write(body)
            return
        if not static_allowed(path):
            self.send_error(404)
            return
        super().do_GET()

    def _app_icon(self) -> None:
        qs = parse_qs(urlparse(self.path).query)
        bundle = (qs.get("id") or [""])[0]
        status, body, ctype = fetch_app_icon(bundle)
        if status == "bad":
            self.send_error(400)
            return
        if status == "backoff":
            self.send_response(503)
            self.send_header("Cache-Control", "max-age=15")
            self.send_header("Retry-After", "60")
            self.send_header("Content-Length", "0")
            super().end_headers()
            return
        if status != "hit" or not body:
            self.send_response(404)
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", "0")
            super().end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype or "image/jpeg")
        self.send_header("Cache-Control", "public, max-age=604800")
        self.send_header("Content-Length", str(len(body)))
        super().end_headers()
        self.wfile.write(body)


def main() -> None:
    if not LOCAL_FILE.exists():
        raise SystemExit(f"Missing {LOCAL_FILE} — copy local.example.json to local.json")
    if not TOKEN or not HA_URL:
        raise SystemExit("local.json must set haUrl and token")
    try:
        httpd = ThreadingHTTPServer((LISTEN, PORT), Handler)
    except OSError as exc:
        if getattr(exc, "winerror", None) == 10048 or getattr(exc, "errno", None) == 98:
            raise SystemExit(0) from exc
        raise
    shown = PUBLIC_URL or f"http://127.0.0.1:{PORT}"
    print(f"Theater UI: {shown}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
