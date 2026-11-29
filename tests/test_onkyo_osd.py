"""Onkyo OSD eISCP helpers — no AVR I/O."""
from __future__ import annotations

import json
import struct
import sys
import threading
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pwa"))
import onkyo_osd


class OnkyoOsdTest(unittest.TestCase):
    def test_aliases(self):
        self.assertEqual(onkyo_osd.resolve("setup"), "OSDMENU")
        self.assertEqual(onkyo_osd.resolve("SETUP"), "OSDMENU")
        self.assertEqual(onkyo_osd.resolve("enter"), "OSDENTER")
        self.assertEqual(onkyo_osd.resolve("quick"), "OSDQUICK")
        self.assertEqual(onkyo_osd.resolve("home"), "OSDHOME")
        self.assertEqual(onkyo_osd.resolve("exit"), "OSDEXIT")
        self.assertEqual(onkyo_osd.resolve("up"), "OSDUP")
        self.assertEqual(onkyo_osd.resolve(" down "), "OSDDOWN")
        self.assertEqual(onkyo_osd.resolve("left"), "OSDLEFT")
        self.assertEqual(onkyo_osd.resolve("right"), "OSDRIGHT")
        self.assertEqual(onkyo_osd.resolve("menu"), "OSDMENU")
        with self.assertRaises(ValueError):
            onkyo_osd.resolve(None)

    def test_rejects_unknown_and_raw_iscp(self):
        with self.assertRaises(ValueError):
            onkyo_osd.resolve("OSDUP")
        with self.assertRaises(ValueError):
            onkyo_osd.resolve("PWR01")
        with self.assertRaises(ValueError):
            onkyo_osd.resolve("")

    def test_packet_framing(self):
        data = b"!1OSDUP\r"
        pkt = onkyo_osd.packet("OSDUP")
        header = struct.pack(">4sIIBxxx", b"ISCP", 16, len(data), 1)
        self.assertEqual(pkt, header + data)
        self.assertEqual(pkt[:4], b"ISCP")
        self.assertEqual(int.from_bytes(pkt[4:8], "big"), 16)
        self.assertEqual(int.from_bytes(pkt[8:12], "big"), len(data))

    def test_send_reads_local_config_and_propagates_errors(self):
        sent = {}

        class Sock:
            def sendall(self, data):
                sent["data"] = data

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        with TemporaryDirectory() as tmp:
            missing = Path(tmp) / "local.json"
            with patch.object(onkyo_osd, "LOCAL_FILE", missing):
                self.assertEqual(onkyo_osd.load_local(), {})
                with self.assertRaises(ValueError):
                    onkyo_osd.send("up")
            missing.write_text(json.dumps({"osdHost": "127.0.0.1", "osdPort": 60129}), encoding="utf-8")
            with (
                patch.object(onkyo_osd, "LOCAL_FILE", missing),
                patch.object(onkyo_osd.socket, "create_connection", return_value=Sock()) as connect,
            ):
                self.assertEqual(onkyo_osd.send("enter", timeout=0.1), "OSDENTER")
                connect.assert_called_once_with(("127.0.0.1", 60129), timeout=0.1)
            self.assertTrue(sent["data"].endswith(b"OSDENTER\r"))
            with (
                patch.object(onkyo_osd, "LOCAL_FILE", missing),
                patch.object(onkyo_osd.socket, "create_connection", side_effect=OSError("down")),
                self.assertRaises(OSError),
            ):
                onkyo_osd.send("up")

    def test_send_serializes_concurrent_requests(self):
        state = {"n": 0, "max": 0}
        guard = threading.Lock()

        class Sock:
            def sendall(self, data):
                return None

            def __enter__(self):
                with guard:
                    state["n"] += 1
                    state["max"] = max(state["max"], state["n"])
                time.sleep(0.05)
                return self

            def __exit__(self, *args):
                with guard:
                    state["n"] -= 1
                return False

        with patch.object(onkyo_osd.socket, "create_connection", return_value=Sock()):
            threads = [
                threading.Thread(target=onkyo_osd.send, args=("down", "127.0.0.1", 60128))
                for _ in range(2)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(2)
                self.assertFalse(thread.is_alive())
        self.assertEqual(state["max"], 1)


if __name__ == "__main__":
    unittest.main()
