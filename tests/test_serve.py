"""Offline tests for the hardened PWA server — no Home Assistant or network I/O."""
from __future__ import annotations

import io
import json
import sys
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pwa"))
import serve


class Resp:
    def __init__(self, status=200, body=b"{}", headers=None):
        self.status = status
        self._body = body
        self.headers = headers or {"Content-Type": "application/json"}

    def read(self, amount=-1):
        if amount is None or amount < 0:
            return self._body
        return self._body[:amount]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def request(port, method, path, headers=None, skip_host=False):
    conn = HTTPConnection("127.0.0.1", port, timeout=5)
    conn.putrequest(method, path, skip_host=skip_host)
    for key, value in (headers or {}).items():
        conn.putheader(key, value)
    conn.endheaders()
    resp = conn.getresponse()
    body = resp.read()
    status = resp.status
    got = dict(resp.getheaders())
    conn.close()
    return status, got, body


class ServeHardeningTest(unittest.TestCase):
    def test_validators(self):
        self.assertEqual(serve.request_path("/app.js?v=1#top"), "/app.js")
        self.assertTrue(serve.static_allowed("/"))
        self.assertTrue(serve.static_allowed("/index.html"))
        self.assertTrue(serve.static_allowed("/styles.css"))
        self.assertFalse(serve.static_allowed("/serve.py"))
        self.assertFalse(serve.static_allowed("/onkyo_osd.py"))
        self.assertFalse(serve.static_allowed("/README.md"))
        self.assertTrue(serve.media_src_ok("/api/a.jpg"))
        self.assertFalse(serve.media_src_ok("/api/a\nb"))
        self.assertFalse(serve.media_src_ok("/api/\x7f"))
        self.assertFalse(serve.media_src_ok("../x"))
        self.assertFalse(serve.media_src_ok("/api/../x"))
        self.assertFalse(serve.media_src_ok("//evil"))
        self.assertTrue(serve.media_type_ok("image/png"))
        self.assertTrue(serve.media_type_ok(" image/jpeg ; charset=binary"))
        self.assertFalse(serve.media_type_ok("text/html"))
        self.assertFalse(serve.media_type_ok("image/jpeg\n"))
        self.assertFalse(serve.media_type_ok("image/jpeg\x7f"))

    def test_concurrent_icon_fetches_and_atomic_write(self):
        with TemporaryDirectory() as tmp:
            icon_dir = Path(tmp)
            state = {"n": 0, "max": 0}
            guard = threading.Lock()

            def lookup(bundle):
                with guard:
                    state["n"] += 1
                    state["max"] = max(state["max"], state["n"])
                threading.Event().wait(0.05)
                with guard:
                    state["n"] -= 1
                return "hit", bundle.encode(), "image/png"

            with (
                patch.object(serve, "ICON_DIR", icon_dir),
                patch.object(serve, "_icon_next", 0.0),
                patch.object(serve, "_icon_pause_until", 0.0),
                patch.object(serve.time, "sleep", lambda n: None),
                patch.object(serve, "_lookup_artwork", lookup),
            ):
                threads = [
                    threading.Thread(target=serve.fetch_app_icon, args=(name,))
                    for name in ("com.a", "com.b")
                ]
                for thread in threads:
                    thread.start()
                for thread in threads:
                    thread.join(2)
                    self.assertFalse(thread.is_alive())
            self.assertEqual(state["max"], 2)
            self.assertEqual((icon_dir / "com.a.bin").read_bytes(), b"com.a")
            self.assertEqual(list(icon_dir.glob("*.tmp")), [])

    def test_handler_security_and_caching(self):
        def urlopen(req, timeout=0):
            if "evil" in req.full_url:
                raise OSError("no")
            if "badtype" in req.full_url:
                return Resp(200, b"x", {"Content-Type": "text/html"})
            if "ctrltype" in req.full_url:
                return Resp(200, b"x", {"Content-Type": "image/jpeg\n"})
            if "big" in req.full_url:
                return Resp(200, b"xxxxx", {"Content-Type": "image/jpeg"})
            return Resp(200, b"art", {"Content-Type": "image/png"})

        sent = {}
        calls = []

        def send(cmd):
            calls.append(cmd)
            sent["cmd"] = cmd
            if cmd == "up" and sent.get("fail") == "value":
                raise ValueError("bad")
            if cmd == "up" and sent.get("fail") == "os":
                raise OSError("down")
            return "OSDUP"

        httpd = serve.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        port = httpd.server_address[1]
        try:
            with (
                patch.object(serve, "HA_URL", "http://homeassistant.local"),
                patch.object(serve, "TOKEN", "tok"),
                patch.object(serve, "PUBLIC_URL", "http://127.0.0.1:8765"),
                patch.object(serve, "MEDIA_MAX", 4),
                patch.object(serve, "urlopen", urlopen),
                patch.object(serve.onkyo_osd, "send", send),
            ):
                status, headers, body = request(port, "GET", "/auth.json")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)["token"], "tok")
                self.assertEqual(json.loads(body)["publicUrl"], "http://127.0.0.1:8765")
                self.assertEqual(headers["Cache-Control"], "no-store")

                status, headers, body = request(port, "GET", "/config.local.js")
                self.assertEqual(status, 200)
                self.assertIn(b"window.THEATER_CONFIG", body)
                self.assertTrue(headers["Content-Type"].startswith("application/javascript"))

                status, headers, _ = request(port, "GET", "/styles.css")
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("Cache-Control"), "no-store")

                status, headers, _ = request(port, "GET", "/app.js?v=115")
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("Cache-Control"), "public, max-age=31536000, immutable")

                status, headers, body = request(port, "GET", "/")
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("Cache-Control"), "no-store")
                self.assertIn(b"html", body.lower())

                for blocked in ("/serve.py", "/serve.py#.png", "/onkyo_osd.py", "/README.md", "/README.md#.html"):
                    self.assertEqual(request(port, "GET", blocked)[0], 404)
                for blocked in ("/serve.py", "/README.md", "/app-icon-cache/secret"):
                    self.assertEqual(request(port, "HEAD", blocked)[0], 404)
                self.assertEqual(request(port, "HEAD", "/styles.css")[0], 200)

                for bad_src in ("/media-art?src=", "/media-art?src=../x", "/media-art?src=//evil", "/media-art?src=" + serve.quote("/api/a\nb")):
                    self.assertEqual(request(port, "GET", bad_src)[0], 400)
                status, headers, body = request(port, "GET", "/media-art?src=" + serve.quote("/api/media/a.jpg"))
                self.assertEqual((status, body), (200, b"art"))
                self.assertEqual(headers["Cache-Control"], "max-age=60")
                for bad_upstream in ("/api/evil", "/api/badtype", "/api/ctrltype", "/api/big"):
                    self.assertEqual(request(port, "GET", "/media-art?src=" + serve.quote(bad_upstream))[0], 502)

                status, _, body = request(port, "POST", "/onkyo-osd?cmd=up")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)["cmd"], "OSDUP")

                calls.clear()
                self.assertEqual(request(port, "GET", "/onkyo-osd?cmd=up")[0], 405)
                self.assertEqual(calls, [])

                status, _, body = request(port, "POST", "/onkyo-osd?cmd=up", {"Origin": f"http://127.0.0.1:{port}"})
                self.assertEqual(status, 200)
                status, _, body = request(port, "POST", "/onkyo-osd?cmd=up", {"Origin": f"https://127.0.0.1:{port}"})
                self.assertEqual(status, 200)

                calls.clear()
                for headers_bad, skip_host in (
                    ({"Origin": "http://evil.example"}, False),
                    ({"Origin": "null"}, False),
                    ({"Origin": "http://evil.example"}, True),
                    ({"Origin": f"http://127.0.0.1:{port}", "Host": ":"}, True),
                    ({"Origin": "http://127.0.0.1:1"}, False),
                ):
                    self.assertEqual(request(port, "POST", "/onkyo-osd?cmd=up", headers_bad, skip_host=skip_host)[0], 403)
                self.assertEqual(calls, [])

                sent["fail"] = "value"
                self.assertEqual(request(port, "POST", "/onkyo-osd?cmd=up")[0], 400)
                sent["fail"] = "os"
                self.assertEqual(request(port, "POST", "/onkyo-osd?cmd=up")[0], 502)
                self.assertEqual(request(port, "POST", "/elsewhere")[0], 404)
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

    def test_log_message_and_main(self):
        handler = serve.Handler.__new__(serve.Handler)
        handler.address_string = lambda: "127.0.0.1"
        with patch.object(sys, "stdout", None):
            handler.log_message("%s", "quiet")
        buf = io.StringIO()
        with patch.object(sys, "stdout", buf):
            handler.log_message("%s", "hi")
        self.assertIn("hi", buf.getvalue())

        with TemporaryDirectory() as tmp:
            missing = Path(tmp) / "local.json"
            with patch.object(serve, "LOCAL_FILE", missing), self.assertRaises(SystemExit):
                serve.main()
            missing.write_text("{}", encoding="utf-8")
            with patch.object(serve, "LOCAL_FILE", missing), patch.object(serve, "TOKEN", ""), self.assertRaises(SystemExit):
                serve.main()

            seen = {}

            class Server:
                def __init__(self, addr, handler_cls):
                    seen["addr"] = addr

                def serve_forever(self):
                    return None

            with (
                patch.object(serve, "LOCAL_FILE", missing),
                patch.object(serve, "TOKEN", "tok"),
                patch.object(serve, "HA_URL", "http://homeassistant.local"),
                patch.object(serve, "LISTEN", "127.0.0.1"),
                patch.object(serve, "PORT", 8765),
                patch.object(serve, "ThreadingHTTPServer", Server),
            ):
                serve.main()
            self.assertEqual(seen["addr"], ("127.0.0.1", 8765))


if __name__ == "__main__":
    unittest.main()
