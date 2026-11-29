"use strict";

const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..", "..");
const PWA = path.join(ROOT, "pwa");

function readPwa(name) {
  return fs.readFileSync(path.join(PWA, name), "utf8");
}

function evalPwa(scope, name) {
  const file = path.join(PWA, name).replace(/\\/g, "/");
  const src = readPwa(name);
  scope.eval(src + "\n//# sourceURL=file:///" + file);
}

function defaultStates(activity, extra) {
  const roles = {
    "script.watch_bluray": "off",
    "script.watch_streaming": "off",
    "script.play_xbox": "off",
    "script.theater_shutdown": "off",
    "script.theater_resync": "off",
    "input_select.theater_activity": activity || "Idle",
    "input_text.theater_last_error": "",
    "sensor.jvc_projector_power_state": "off",
    "switch.lumagen_radiancepro_power": "off",
    "select.lumagen_radiancepro_input": "Blu-ray (3)",
    "select.lumagen_radiancepro_memory": "MEMA",
    "media_player.tx_rz800": "on",
    "media_player.panasonic_bluray": "off",
    "remote.panasonic_bluray": "on",
    "media_player.xbox": "off",
    "remote.xbox": "on",
    "media_player.apple_tv": "off",
    "remote.apple_tv": "on",
    "button.lumagen_radiancepro_restart_outputs": "unknown",
    "select.jvc_projector_input": "hdmi1",
    "select.jvc_projector_picture_mode": "cinema",
    "sensor.jvc_projector_content_type": "hdr10",
    "sensor.jvc_projector_colorimetry": "bt709",
    "sensor.jvc_projector_source_display": "4K60",
    "sensor.jvc_projector_light_source_time": "312",
    "sensor.lumagen_radiancepro_input_video_status": "Active Video",
    "sensor.lumagen_radiancepro_logical_input": "1",
    "sensor.lumagen_radiancepro_source_resolution": "2160",
    "sensor.lumagen_radiancepro_source_refresh_rate": "60",
    "sensor.lumagen_radiancepro_source_dynamic_range": "HDR",
    "sensor.lumagen_radiancepro_output_resolution": "2160",
    "sensor.lumagen_radiancepro_output_refresh_rate": "60",
    "sensor.lumagen_radiancepro_output_colorspace": "BT.2020",
    "sensor.lumagen_radiancepro_output_cms_label": "Film",
    "sensor.lumagen_radiancepro_output_style_label": "MEMA",
    "button.lumagen_radiancepro_reload_config": "unknown",
  };
  const attrs = {
    "media_player.tx_rz800": {
      volume_level: 0.42,
      is_volume_muted: false,
      source: "VIDEO3 ··· GAME/TV ··· GAME",
      sound_mode: "DIRECT",
      sound_mode_list: ["DIRECT", "Dolby Atmos", "THX Cinema"],
      audio_information: {
        input_signal_format: "Dolby TrueHD",
        input_frequency: "48 kHz",
        output_channels: "7.1 ch",
        listening_mode: "Direct",
      },
    },
    "select.jvc_projector_picture_mode": {
      options: ["cinema", "natural", "frame_adapt_hdr"],
    },
  };
  if (extra) {
    for (const [entity_id, value] of Object.entries(extra)) {
      if (value && typeof value === "object" && !Array.isArray(value) && ("state" in value || "attributes" in value)) {
        roles[entity_id] = value.state != null ? value.state : "unknown";
        attrs[entity_id] = Object.assign({}, attrs[entity_id] || {}, value.attributes || {});
      } else {
        roles[entity_id] = value;
      }
    }
  }
  return Object.entries(roles).map(([entity_id, state]) => ({
    entity_id,
    state,
    attributes: attrs[entity_id] || {},
  }));
}

function defaultBrowse(msg) {
  const entity = String(msg.entity_id || "");
  if (entity.includes("apple")) {
    if (msg.media_content_id) {
      return {
        media_content_id: msg.media_content_id,
        media_content_type: msg.media_content_type || "apps",
        children: [
          { media_content_type: "app", media_content_id: "com.apple.TVWatchList", title: "TV" },
          { media_content_type: "app", media_content_id: "apps", title: "apps" },
          { media_content_type: "movie", media_content_id: "", title: "" },
          null,
        ],
      };
    }
    return {
      title: "Apps",
      media_class: "directory",
      media_content_type: "apps",
      media_content_id: "",
      children: [
        {
          media_content_id: "apps",
          title: "Apps",
          media_content_type: "apps",
          can_expand: true,
          children: [],
        },
      ],
    };
  }
  if (msg.media_content_id === "fail-folder") {
    return { __fail: true };
  }
  if (msg.media_content_id) {
    return {
      media_content_id: msg.media_content_id,
      children: [
        { can_play: true, media_content_id: "APP3", title: "Hulu", thumbnail: "https://cdn.example/h.png", media_content_type: "channel" },
        { can_play: true, media_content_id: "9WZDNCRFJ3TJ", title: "Netflix" },
      ],
    };
  }
  return {
    title: "Apps",
    media_class: "directory",
    media_content_type: "app",
    media_content_id: "",
    children: [
      { title: "Netflix", media_content_id: "9WZDNCRFJ3TJ", media_content_type: "app", can_play: true, can_expand: false, thumbnail: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3Crect fill='%23e50914' width='96' height='96'/%3E%3Ctext x='48' y='58' text-anchor='middle' fill='white' font-size='28' font-family='sans-serif'%3EN%3C/text%3E%3C/svg%3E" },
      { title: "Disney+", media_content_id: "9NXQXX0F5D06", media_content_type: "app", can_play: true, can_expand: false, thumbnail: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3Crect fill='%23113ccf' width='96' height='96'/%3E%3Ctext x='48' y='58' text-anchor='middle' fill='white' font-size='22' font-family='sans-serif'%3ED%2B%3C/text%3E%3C/svg%3E" },
      { title: "Halo Infinite", media_content_id: "9PLN1J1P8P8J", media_content_type: "game", can_play: true, can_expand: false, thumbnail: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3Crect fill='%233a7d44' width='96' height='96'/%3E%3Ctext x='48' y='58' text-anchor='middle' fill='white' font-size='28' font-family='sans-serif'%3EH%3C/text%3E%3C/svg%3E" },
      { title: "YouTube", media_content_id: "9WZDNCRF1Q69", media_content_type: "app", can_play: true, can_expand: false, thumbnail: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3Crect fill='%23ff0000' width='96' height='96'/%3E%3Ctext x='48' y='58' text-anchor='middle' fill='white' font-size='28' font-family='sans-serif'%3EYT%3C/text%3E%3C/svg%3E" },
      { title: "No Art App", media_content_id: "9NOTHUMB0001", media_content_type: "app", can_play: true, can_expand: false, thumbnail: "" },
    ],
  };
}

function createFakeWebSocket(getStates, hooks) {
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      this.listeners = { open: [], close: [], error: [], message: [] };
      FakeWebSocket.instances.push(this);
      const self = this;
      queueMicrotask(() => {
        if (hooks && hooks.neverOpen) return;
        self.readyState = FakeWebSocket.OPEN;
        self.listeners.open.forEach((fn) => fn());
        if (!(hooks && hooks.skipAuth)) self._emit({ type: "auth_required" });
      });
    }
    addEventListener(type, fn) {
      (this.listeners[type] || []).push(fn);
    }
    close() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      this.listeners.close.forEach((fn) => fn());
    }
    send(raw) {
      const msg = JSON.parse(raw);
      this.sent.push(msg);
      if (hooks && hooks.onSend) {
        const custom = hooks.onSend(msg, this);
        if (custom === false) return;
        if (custom) {
          queueMicrotask(() => this._emit(custom));
          return;
        }
      }
      if (msg.type === "auth") {
        queueMicrotask(() => this._emit({ type: "auth_ok" }));
      } else if (msg.type === "get_states") {
        queueMicrotask(() => this._emit({
          id: msg.id,
          type: "result",
          success: true,
          result: typeof getStates === "function" ? getStates() : getStates,
        }));
      } else if (msg.type === "subscribe_entities" || msg.type === "call_service") {
        queueMicrotask(() => this._emit({
          id: msg.id,
          type: "result",
          success: true,
          result: {},
        }));
      } else {
        queueMicrotask(() => {
          const result = defaultBrowse(msg);
          if (result && result.__fail) {
            this._emit({
              id: msg.id,
              type: "result",
              success: false,
              error: { message: "browse failed" },
            });
            return;
          }
          this._emit({ id: msg.id, type: "result", success: true, result });
        });
      }
    }
    _emit(data) {
      const ev = { data: JSON.stringify(data) };
      this.listeners.message.forEach((fn) => fn(ev));
    }
  }
  FakeWebSocket.CONNECTING = 0;
  FakeWebSocket.OPEN = 1;
  FakeWebSocket.CLOSING = 2;
  FakeWebSocket.CLOSED = 3;
  FakeWebSocket.instances = [];
  return FakeWebSocket;
}

async function flush(rounds) {
  for (let i = 0; i < (rounds || 12); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function fire(window, el, type, props) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true });
  Object.assign(ev, { pointerType: "touch", button: 0 }, props || {});
  el.dispatchEvent(ev);
  return ev;
}

function press(window, el, props) {
  const hit = (window.TheaterControls && window.TheaterControls.hapticHitTarget)
    ? window.TheaterControls.hapticHitTarget(el)
    : el;
  return fire(window, hit, "pointerdown", props);
}

function bootDom(options) {
  options = options || {};
  let html = options.html || readPwa("index.html").replace(/<script[\s\S]*?<\/script>/g, "");
  for (const id of options.stripIds || []) {
    html = html.replaceAll(`id="${id}"`, `id="${id}-stripped"`);
  }
  const dom = new JSDOM(html, {
    url: options.url || "http://127.0.0.1:8765/",
    pretendToBeVisual: true,
    runScripts: "outside-only",
    userAgent: options.userAgent || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0",
  });
  const { window } = dom;
  if (options.standalone) {
    Object.defineProperty(window.navigator, "standalone", {
      configurable: true,
      get() { return true; },
    });
  }
  if (Object.prototype.hasOwnProperty.call(options, "matchMedia")) {
    window.matchMedia = options.matchMedia;
  }
  if (options.noVisualViewport) {
    Object.defineProperty(window, "visualViewport", { configurable: true, value: undefined });
  }
  if (options.noResizeObserver) {
    window.ResizeObserver = undefined;
  }
  if (options.userAgent) {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      get() { return options.userAgent; },
    });
  }
  const errors = [];
  window.addEventListener("error", (ev) => errors.push(ev.error || ev.message));
  window.addEventListener("unhandledrejection", (ev) => errors.push(ev.reason));
  const vibrateCalls = [];
  window.navigator.vibrate = (ms) => {
    vibrateCalls.push(ms);
    return true;
  };
  const fetches = [];
  window.fetch = async (url, init) => {
    const href = String(url);
    fetches.push({ url: href, init: init || {} });
    if (href.includes("auth.json")) {
      return { ok: true, json: async () => ({ haUrl: "http://homeassistant.local", token: "test-token" }) };
    }
    if (href.includes("contracts.json")) {
      return { ok: true, json: async () => JSON.parse(readPwa("contracts.json")) };
    }
    if (href.includes("onkyo-osd")) {
      if (options.osdFail) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: false };
  };
  if (options.fetchImpl) window.fetch = options.fetchImpl;
  const FakeWebSocket = createFakeWebSocket(
    options.states || defaultStates(options.activity, options.extra),
    options.wsHooks,
  );
  window.WebSocket = FakeWebSocket;
  if (options.timerUnref) {
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    const origSetTimeout = window.setTimeout.bind(window);
    const origClearTimeout = window.clearTimeout.bind(window);
    const wrap = (id) => ({ id, unref() {} });
    window.setInterval = (fn, ms, ...args) => wrap(origSetInterval(fn, ms, ...args));
    window.clearInterval = (handle) => origClearInterval(handle && handle.id != null ? handle.id : handle);
    window.setTimeout = (fn, ms, ...args) => wrap(origSetTimeout(fn, ms, ...args));
    window.clearTimeout = (handle) => origClearTimeout(handle && handle.id != null ? handle.id : handle);
  }
  if (!options.noResizeObserver && typeof window.ResizeObserver !== "function") {
    window.ResizeObserver = class ResizeObserver {
      constructor(cb) { this.cb = cb; }
      observe() { if (this.cb) this.cb(); }
      disconnect() {}
    };
  }
  if (!options.noVisualViewport && !window.visualViewport) {
    window.visualViewport = {
      addEventListener() {},
      removeEventListener() {},
    };
  }
  evalPwa(window, "config.js");
  if (typeof options.mutateConfig === "function") {
    options.mutateConfig(window.THEATER_CONFIG);
  }
  if (!options.skipControls) evalPwa(window, "controls.js");
  ["ha_client.js", "contracts.js", "app_library.js", "sheets_core.js"].forEach((name) => {
    evalPwa(window, name);
  });
  ["jvc.js", "lumagen.js", "onkyo.js", "panasonic.js", "xbox.js", "appletv.js"].forEach((name) => {
    evalPwa(window, path.join("sheets", name));
  });
  if (options.beforeApp) options.beforeApp(window);
  evalPwa(window, "app.js");
  return { window, document: window.document, FakeWebSocket, errors, vibrateCalls, fetches, fire: (el, type, props) => fire(window, el, type, props) };
}

async function bootApp(options) {
  const ctx = bootDom(options);
  await flush();
  return ctx;
}

module.exports = {
  ROOT,
  PWA,
  readPwa,
  evalPwa,
  defaultStates,
  flush,
  fire,
  press,
  bootDom,
  bootApp,
  IPHONE_UA: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
};
