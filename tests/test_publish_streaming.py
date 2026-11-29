"""Offline graph checks for the sample activity publisher.

Building a script graph must not call Home Assistant.
"""
from __future__ import annotations

import importlib.util
import json
import runpy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PUBLISHER = ROOT / "examples" / "jvc-lumagen-onkyo" / "publish_activity_scripts.py"


def load_publisher():
    name = "jvc_publish_activity_scripts"
    sys.modules.pop(name, None)
    spec = importlib.util.spec_from_file_location(name, PUBLISHER)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def commands(node):
    found = []
    if isinstance(node, dict):
        data = node.get("data")
        if isinstance(data, dict) and "command" in data:
            found.append(data["command"])
        for value in node.values():
            found.extend(commands(value))
    elif isinstance(node, list):
        for item in node:
            found.extend(commands(item))
    return found


def entity_ids(node):
    found = []
    if isinstance(node, dict):
        target = node.get("target")
        if isinstance(target, dict) and "entity_id" in target:
            found.append(target["entity_id"])
        for value in node.values():
            found.extend(entity_ids(value))
    elif isinstance(node, list):
        for item in node:
            found.extend(entity_ids(item))
    return found


def turn_off_targets(node):
    found = []
    if isinstance(node, dict):
        if node.get("action") == "script.turn_off":
            found.append(node.get("target", {}).get("entity_id"))
        for value in node.values():
            found.extend(turn_off_targets(value))
    elif isinstance(node, list):
        for item in node:
            found.extend(turn_off_targets(item))
    return found


class _Ha:
    def __init__(self):
        self.calls = []
        self.result = (200, {"ok": True})

    def ha(self, path, method="GET", data=None, timeout=30):
        self.calls.append((path, method, data, timeout))
        return self.result


class PublishStreamingTest(unittest.TestCase):
    def setUp(self):
        self.ha = _Ha()
        sys.modules["ha_client"] = self.ha
        self.pub = load_publisher()

    def base_profile(self):
        return {
            "gameSource": "GAME",
            "xboxMac": "00:11:22:33:44:55",
            "wolButton": "button.wol",
            "broadcastAddress": "255.255.255.255",
        }

    def stream_profile(self, **overrides):
        profile = self.base_profile()
        profile.update({
            "streamInput": "Xbox (1)",
            "streamLogical": "1",
            "appletv": "media_player.apple_tv",
            "appletvRemote": "remote.apple_tv",
        })
        profile.update(overrides)
        return profile

    def ids(self, profile):
        return [sid for sid, _cfg in self.pub.published_scripts(profile)]

    def by_id(self, profile):
        return dict(self.pub.published_scripts(profile))

    def test_without_stream_keys_omits_streaming_and_suspend(self):
        scripts = self.by_id(self.base_profile())
        self.assertEqual(list(scripts), ["play_xbox", "watch_bluray", "theater_shutdown", "theater_resync"])
        blob = json.dumps(scripts)
        self.assertNotIn("suspend", blob)
        self.assertNotIn("wakeup", blob)
        self.assertNotIn("media_player.apple_tv", blob)
        self.assertNotIn("watch_streaming", blob)
        xbox = scripts["play_xbox"]
        self.assertEqual(xbox["mode"], "restart")
        xbox_blob = json.dumps(xbox)
        self.assertIn("Xbox (2)", xbox_blob)
        self.assertNotIn("Xbox (1)", xbox_blob)
        self.assertIn('"2"', xbox_blob)
        self.assertIn("WakeUp", commands(xbox))
        self.assertEqual(turn_off_targets(xbox), ["script.watch_bluray"])
        self.assertEqual(turn_off_targets(scripts["watch_bluray"]), ["script.play_xbox"])
        self.assertEqual(
            turn_off_targets(scripts["theater_shutdown"]),
            ["script.watch_bluray", "script.play_xbox"],
        )
        self.assertEqual(
            self.pub.activity_options(scripts),
            ["Idle", "Watch Blu-Ray", "Play Xbox"],
        )
        resync = scripts["theater_resync"]
        self.assertEqual(resync["alias"], "Theater Resync")
        self.assertNotIn("script.watch_streaming", entity_ids(resync))
        self.assertEqual(
            [step["conditions"][0]["state"] for step in resync["sequence"][0]["choose"]],
            ["Watch Blu-Ray", "Play Xbox"],
        )
        self.assertIn("Watch Blu-Ray or Play Xbox", json.dumps(resync))
        self.assertNotIn("Watch Streaming", json.dumps(resync))
        self.assertEqual(self.ha.calls, [])

    def test_with_stream_keys_wakes_and_suspends_elsewhere(self):
        scripts = self.by_id(self.stream_profile())
        self.assertEqual(
            list(scripts),
            ["play_xbox", "watch_bluray", "watch_streaming", "theater_shutdown", "theater_resync"],
        )
        streaming = scripts["watch_streaming"]
        self.assertEqual(streaming["alias"], "Watch Streaming")
        self.assertEqual(streaming["mode"], "restart")
        self.assertIn("wakeup", commands(streaming))
        self.assertNotIn("suspend", commands(streaming))
        self.assertNotIn("play_media", json.dumps(streaming))
        self.assertIn("remote.apple_tv", entity_ids(streaming))
        self.assertIn("media_player.apple_tv", json.dumps(streaming))
        for sid in ("play_xbox", "watch_bluray", "theater_shutdown"):
            self.assertIn("suspend", commands(scripts[sid]))
            self.assertIn("remote.apple_tv", entity_ids(scripts[sid]))
        self.assertEqual(turn_off_targets(scripts["watch_bluray"]), ["script.watch_streaming", "script.play_xbox"])
        self.assertEqual(turn_off_targets(streaming), ["script.watch_bluray", "script.play_xbox"])
        self.assertEqual(turn_off_targets(scripts["play_xbox"]), ["script.watch_bluray", "script.watch_streaming"])
        self.assertEqual(
            turn_off_targets(scripts["theater_shutdown"]),
            ["script.watch_bluray", "script.watch_streaming", "script.play_xbox"],
        )
        self.assertEqual(turn_off_targets(self.pub.header("Idle", self.pub.stream_profile(self.stream_profile()))), [])
        self.assertEqual(
            self.pub.activity_options(scripts),
            ["Idle", "Watch Blu-Ray", "Play Xbox", "Watch Streaming"],
        )
        resync = scripts["theater_resync"]
        self.assertEqual(
            [step["conditions"][0]["state"] for step in resync["sequence"][0]["choose"]],
            ["Watch Blu-Ray", "Watch Streaming", "Play Xbox"],
        )
        self.assertEqual(
            [step["sequence"][0]["target"]["entity_id"] for step in resync["sequence"][0]["choose"]],
            ["script.watch_bluray", "script.watch_streaming", "script.play_xbox"],
        )
        self.assertIn("Watch Blu-Ray, Watch Streaming, or Play Xbox", json.dumps(resync))
        self.assertEqual(self.ha.calls, [])

    def test_stream_route_comes_from_the_profile(self):
        scripts = self.by_id(self.stream_profile(streamInput="Apple TV (4)", streamLogical="4"))
        streaming = json.dumps(scripts["watch_streaming"])
        self.assertIn("Apple TV (4)", streaming)
        self.assertIn("expected Apple TV (4).", streaming)
        xbox = json.dumps(scripts["play_xbox"])
        self.assertIn("Xbox (2)", xbox)
        self.assertNotIn("Xbox (1)", xbox)
        self.assertNotIn("Apple TV (4)", xbox)

    def test_blank_or_missing_stream_field_omits_the_script(self):
        for key in ("streamInput", "streamLogical", "appletv", "appletvRemote"):
            missing = self.stream_profile()
            del missing[key]
            self.assertNotIn("watch_streaming", self.ids(missing))
            blank = self.stream_profile(**{key: "  "})
            self.assertIsNone(self.pub.stream_profile(blank))
            self.assertNotIn("watch_streaming", self.ids(blank))
            self.assertNotIn("suspend", json.dumps(self.by_id(blank)))
        self.assertIsNone(self.pub.stream_profile({}))
        self.assertEqual(self.ha.calls, [])

    def test_jvc_waits_fail_with_activity_reason_and_conditional_hdmi_waits(self):
        steps = self.pub.ensure_jvc_on("Watch Blu-Ray")
        self.assertIn("jvc_power_at_start", steps[0]["variables"])
        cooling_at = next(i for i, s in enumerate(steps) if s.get("alias") == "Wait JVC cooling to finish")
        self.assertIs(steps[cooling_at]["continue_on_timeout"], True)
        self.assertEqual(steps[cooling_at]["timeout"], "00:05:00")
        cooling_msg = "Watch Blu-Ray failed: JVC is still cooling after 5 minutes."
        self.assertEqual(steps[cooling_at + 1]["then"][-1], {"stop": cooling_msg, "error": True})

        warming_at = next(i for i, s in enumerate(steps) if s.get("alias") == "Wait JVC warming or on")
        self.assertIs(steps[warming_at]["continue_on_timeout"], True)
        self.assertEqual(steps[warming_at]["timeout"], "00:01:00")
        warming_msg = (
            "Watch Blu-Ray failed: JVC is {{ states('sensor.jvc_projector_power_state') }}, "
            "expected warming or on."
        )
        self.assertEqual(steps[warming_at + 1]["then"][-1], {"stop": warming_msg, "error": True})

        hdmi_at = next(i for i, s in enumerate(steps) if s.get("alias") == "Projector HDMI active")
        self.assertEqual(hdmi_at, warming_at + 2)
        self.assertEqual(steps[hdmi_at]["then"][0]["delay"], {"seconds": 10})

        chain = json.dumps(self.pub.power_on_chain("Watch Blu-Ray", "Blu-ray (3)", "3"))
        for alias, condition in {
            "Projector HDMI active": "jvc_power_at_start not in ['on', 'warming']",
            "Lumagen HDMI active": "lumagen_power_at_start != 'on'",
            "Onkyo settle": "onkyo_state_at_start not in ['on', 'playing', 'paused', 'idle']",
        }.items():
            self.assertIn('"alias": "' + alias + '"', chain)
            self.assertIn(condition, chain)
        self.assertIn('{"seconds": 10}', chain)
        self.assertIn('{"seconds": 5}', chain)
        self.assertIn('{"seconds": 3}', chain)
        self.assertNotIn("Lumagen boot settle", chain)

    def test_lumagen_fast_fail_and_per_device_route_failures(self):
        lumagen_steps = self.pub.ensure_lumagen_on()
        lumagen = json.dumps(lumagen_steps)
        self.assertEqual(lumagen.count('"action": "switch.turn_on"'), 1)
        self.assertNotIn("reload_config_entry", lumagen)
        self.assertIn('"timeout": "00:02:00"', lumagen)
        self.assertEqual(sum(self.pub.LUMAGEN_ACTIVITY_FAIL in json.dumps(s) for s in lumagen_steps), 2)
        self.assertLessEqual(len(self.pub.LUMAGEN_ACTIVITY_FAIL), 255)

        chain_steps = self.pub.power_on_chain("Watch Blu-Ray", "Blu-ray (3)", "3")
        shutdown_wait_at = next(i for i, s in enumerate(chain_steps) if s.get("alias") == "Wait shutdown to finish")
        early_guard_at = next(i for i, s in enumerate(chain_steps) if self.pub.LUMAGEN_NOT_READY in json.dumps(s))
        jvc_on_at = next(i for i, s in enumerate(chain_steps) if s.get("alias") == "JVC on if needed")
        self.assertLess(shutdown_wait_at, early_guard_at)
        self.assertLess(early_guard_at, jvc_on_at)

        lumagen_fail = next(
            i for i, s in enumerate(chain_steps)
            if "not is_state('" + self.pub.LUMAGEN_POWER + "', 'on')" in json.dumps(s)
        )
        onkyo_settle = next(i for i, s in enumerate(chain_steps) if s.get("alias") == "Onkyo settle")
        self.assertLess(lumagen_fail, onkyo_settle)

        scripts = self.by_id(self.stream_profile())
        for sid, expected_input, source_hint in (
            ("watch_bluray", "Blu-ray (3)", "disc player is {{ states('media_player.panasonic_bluray') }}"),
            ("watch_streaming", "Xbox (1)", "Apple TV is {{ states('media_player.apple_tv') }}"),
            ("play_xbox", "Xbox (2)", "Xbox is {{ states('media_player.xbox') }}"),
        ):
            seq = scripts[sid]["sequence"]
            blob = json.dumps(seq)
            self.assertIn("Lumagen input is {{ states('select.lumagen_radiancepro_input') }}, expected " + expected_input + ".", blob)
            self.assertIn("Lumagen memory is {{ states('select.lumagen_radiancepro_memory') }}, expected MEMA.", blob)
            self.assertIn("JVC input is {{ states('select.jvc_projector_input') }}, expected hdmi1.", blob)
            self.assertIn("Onkyo source is {{ state_attr('media_player.tx_rz800', 'source') }}, expected GAME.", blob)
            self.assertIn(source_hint, blob)
            set_at = next(i for i, s in enumerate(seq) if s.get("action") == "input_select.set_options")
            sel_at = next(i for i, s in enumerate(seq) if s.get("action") == "input_select.select_option")
            dismiss_at = next(
                i for i, s in enumerate(seq)
                if s.get("action") == "persistent_notification.dismiss"
                and s.get("data", {}).get("notification_id") == "theater_activity"
            )
            jvc_step = next(i for i, s in enumerate(seq) if s.get("alias") == "JVC on if needed")
            self.assertLess(set_at, sel_at)
            self.assertLess(sel_at, dismiss_at)
            self.assertLess(dismiss_at, jvc_step)

    def test_shutdown_guards_lumagen_and_post_shutdown_fail_if(self):
        scripts = self.by_id(self.stream_profile())
        seq = scripts["theater_shutdown"]["sequence"]
        idle_at = next(
            i for i, s in enumerate(seq)
            if s.get("action") == "input_select.select_option"
            and s.get("data", {}).get("option") == "Idle"
        )
        dismiss_at = next(
            i for i, s in enumerate(seq)
            if s.get("action") == "persistent_notification.dismiss"
            and s.get("data", {}).get("notification_id") == "theater_activity"
        )
        lumagen_off_at = next(i for i, s in enumerate(seq) if s.get("alias") == "Lumagen off unless off")
        self.assertLess(idle_at, dismiss_at)
        self.assertLess(dismiss_at, lumagen_off_at)
        lumagen_off = seq[lumagen_off_at]
        self.assertIn("not is_state('switch.lumagen_radiancepro_power', 'off')", json.dumps(lumagen_off["if"]))
        self.assertEqual(lumagen_off["then"][0]["action"], "switch.turn_off")
        self.assertEqual(lumagen_off["then"][1]["timeout"], "00:00:30")
        self.assertIn("is_state('switch.lumagen_radiancepro_power', 'off')", lumagen_off["then"][1]["wait_template"])
        self.assertNotIn("reload_config_entry", json.dumps(seq))

        stops = [
            s.get("then", [{}])[-1].get("stop")
            for s in seq
            if isinstance(s, dict) and s.get("then")
        ]
        for msg in (
            self.pub.ONKYO_SHUTDOWN_FAIL,
            self.pub.JVC_SHUTDOWN_FAIL,
            self.pub.LUMAGEN_SHUTDOWN_STAYED_ON,
            self.pub.LUMAGEN_SHUTDOWN_LINK_LOST,
        ):
            self.assertIn(msg, stops)
            self.assertLessEqual(len(msg), 255)
        self.assertIn("serial bridge", self.pub.LUMAGEN_SHUTDOWN_LINK_LOST.lower())
        self.assertNotIn("usr", self.pub.LUMAGEN_SHUTDOWN_LINK_LOST.lower())
        jvc_at = next(i for i, s in enumerate(seq) if s.get("alias") == "JVC off if on")
        stayed_on_at = next(
            i for i, s in enumerate(seq)
            if isinstance(s, dict) and s.get("then", [{}])[-1] == {"stop": self.pub.LUMAGEN_SHUTDOWN_STAYED_ON, "error": True}
        )
        self.assertLess(jvc_at, stayed_on_at)

    def test_lumagen_silent_automation_helper(self):
        cfg = self.pub.lumagen_silent_automation("mobile_app_phone")
        blob = json.dumps(cfg)
        self.assertEqual(cfg["mode"], "restart")
        self.assertEqual(cfg["triggers"][0]["for"], "00:15:00")
        self.assertEqual(cfg["triggers"][0]["value_template"], self.pub.LUMAGEN_NOT_READY)
        self.assertEqual(cfg["triggers"][1]["to"], ["on", "off"])
        self.assertEqual(cfg["triggers"][2], {"platform": "homeassistant", "event": "start", "id": "started"})
        self.assertIn("notify.mobile_app_phone", blob)
        self.assertIn("persistent_notification.dismiss", blob)
        self.assertIn("serial bridge", self.pub.LUMAGEN_SILENT_MESSAGE.lower())
        self.assertNotIn("usr", self.pub.LUMAGEN_SILENT_MESSAGE.lower())
        bare = json.dumps(self.pub.lumagen_silent_automation(""))
        self.assertNotIn("notify.", bare)
        self.assertIn("persistent_notification.create", bare)

    def test_disk_profile_publishes_streaming_without_calling_ha(self):
        scripts = dict(self.pub.published_scripts())
        self.assertIn("watch_streaming", scripts)
        sel = next(
            step for step in scripts["watch_streaming"]["sequence"]
            if step.get("action") == "input_select.select_option"
        )
        self.assertEqual(sel["data"]["option"], "Watch Streaming")
        seen = []
        self.pub.put_script = lambda sid, cfg: seen.append(sid)
        self.assertEqual(self.pub.main(), 0)
        self.assertEqual(
            seen,
            ["play_xbox", "watch_bluray", "watch_streaming", "theater_shutdown", "theater_resync"],
        )
        path, method, data, timeout = self.ha.calls[0]
        self.assertTrue(path.endswith("/input_select/set_options"))
        self.assertEqual(method, "POST")
        self.assertEqual(data["entity_id"], "input_select.theater_activity")
        self.assertEqual(data["options"], ["Idle", "Watch Blu-Ray", "Play Xbox", "Watch Streaming"])
        self.assertEqual(timeout, 30)
        self.assertEqual(len(self.ha.calls), 1)

    def test_put_script_posts_and_rejects_failures(self):
        self.pub.put_script("watch_streaming", {"alias": "Watch Streaming"})
        path, method, data, timeout = self.ha.calls[-1]
        self.assertTrue(path.endswith("/watch_streaming"))
        self.assertEqual(method, "POST")
        self.assertEqual(data["alias"], "Watch Streaming")
        self.assertEqual(timeout, 60)
        self.ha.result = (201, "created")
        self.pub.put_script("watch_bluray", {"alias": "Watch Blu-Ray"})
        self.ha.result = (200, None)
        self.pub.put_script("theater_shutdown", {"alias": "Theater Shutdown"})
        self.ha.result = (500, {"err": True})
        with self.assertRaises(SystemExit) as raised:
            self.pub.put_script("play_xbox", {"alias": "Play Xbox"})
        self.assertIn("play_xbox", str(raised.exception))
        self.ha.result = (200, {"ok": True})
        self.pub.ensure_activity_options(["Idle", "Watch Blu-Ray", "Play Xbox"])
        path, method, data, timeout = self.ha.calls[-1]
        self.assertTrue(path.endswith("/input_select/set_options"))
        self.assertEqual(method, "POST")
        self.assertEqual(data["options"], ["Idle", "Watch Blu-Ray", "Play Xbox"])
        self.assertEqual(timeout, 30)
        self.ha.result = (201, None)
        self.pub.ensure_activity_options(["Idle"])
        self.ha.result = (500, {"err": True})
        with self.assertRaises(SystemExit) as options_failed:
            self.pub.ensure_activity_options(["Idle"])
        self.assertIn("theater activity options", str(options_failed.exception))

    def test_module_entry_publishes_through_the_client(self):
        with self.assertRaises(SystemExit) as raised:
            runpy.run_path(str(PUBLISHER), run_name="__main__")
        self.assertEqual(raised.exception.code, 0)
        posted = [path.rsplit("/", 1)[-1] for path, _method, _data, _timeout in self.ha.calls]
        self.assertEqual(
            posted,
            ["set_options", "play_xbox", "watch_bluray", "watch_streaming", "theater_shutdown", "theater_resync"],
        )


if __name__ == "__main__":
    unittest.main()
