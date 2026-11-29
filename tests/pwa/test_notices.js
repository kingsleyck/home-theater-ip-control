"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { bootApp, press, fire, flush, readPwa } = require("./harness");

function bannerOf(ctx) {
  return ctx.document.getElementById("banner");
}

function noticeOf(ctx) {
  return ctx.document.getElementById("notice");
}

function stop(ctx) {
  if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
  if (ctx && ctx.window) ctx.window.close();
}

function disconnect(ctx) {
  const sock = ctx.FakeWebSocket.instances[0];
  sock.close();
  ctx.window.__theater.clearReconnectTimer();
  return sock;
}

function emitHours(ctx, hours) {
  const sock = ctx.FakeWebSocket.instances[0];
  sock._emit({
    type: "event",
    event: {
      c: {
        "sensor.jvc_projector_light_source_time": { "+": { s: String(hours) } },
      },
    },
  });
}

describe("command failure notices", () => {
  it("shows an HA rejection in the notice and keeps it across a later state event", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        activity: "Play Xbox",
        extra: { "media_player.xbox": "on" },
        wsHooks: {
          onSend(msg) {
            if (msg.type === "call_service" && msg.domain === "remote") {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "Xbox unreachable" },
              };
            }
            return null;
          },
        },
      });
      const button = ctx.document.querySelector('[data-xbox="A"]');
      assert.equal(button.disabled, false);
      press(ctx.window, button);
      await flush();
      const banner = bannerOf(ctx);
      const notice = noticeOf(ctx);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Xbox unreachable");
      assert.equal(banner.classList.contains("hidden"), true);
      assert.equal(banner.textContent, "");
      emitHours(ctx, 999);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Xbox unreachable");
      assert.equal(banner.classList.contains("hidden"), true);
      assert.equal(banner.textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("shows an offline command failure and keeps it across the next render", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        activity: "Watch Blu-Ray",
        extra: { "media_player.panasonic_bluray": "on" },
      });
      disconnect(ctx);
      const button = ctx.document.querySelector("[data-disc]");
      assert.equal(button.disabled, false);
      press(ctx.window, button);
      await flush();
      const banner = bannerOf(ctx);
      const notice = noticeOf(ctx);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Panasonic command failed.");
      assert.equal(banner.classList.contains("hidden"), true);
      assert.equal(banner.textContent, "");
      emitHours(ctx, 1000);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Panasonic command failed.");
      assert.equal(banner.classList.contains("hidden"), true);
      assert.equal(banner.textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("hides an expired notice and still shows it just before eight seconds", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        activity: "Play Xbox",
        extra: { "media_player.xbox": "on" },
        wsHooks: {
          onSend(msg) {
            if (msg.type === "call_service" && msg.domain === "remote") {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "Xbox unreachable" },
              };
            }
            return null;
          },
        },
      });
      let now = 5000000;
      ctx.window.Date.now = () => now;
      press(ctx.window, ctx.document.querySelector('[data-xbox="A"]'));
      await flush();
      const banner = bannerOf(ctx);
      const notice = noticeOf(ctx);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Xbox unreachable");
      assert.equal(banner.textContent, "");
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Xbox unreachable");
      now += 7999;
      emitHours(ctx, 2);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Xbox unreachable");
      now += 2;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(notice.classList.contains("hidden"), true);
      assert.equal(notice.textContent, "");
      assert.equal(banner.classList.contains("hidden"), true);
      assert.equal(banner.textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("shows an expiring notice over the activity error and leaves that error in the banner", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        activity: "Play Xbox",
        extra: {
          "input_text.theater_last_error": "Lamp hours high",
          "media_player.xbox": "on",
        },
        wsHooks: {
          onSend(msg) {
            if (msg.type === "call_service" && msg.domain === "remote") {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "Xbox unreachable" },
              };
            }
            return null;
          },
        },
      });
      const banner = bannerOf(ctx);
      const notice = noticeOf(ctx);
      assert.equal(banner.classList.contains("hidden"), false);
      assert.equal(banner.textContent, "Lamp hours high");
      assert.equal(notice.classList.contains("hidden"), true);
      let now = 5000000;
      ctx.window.Date.now = () => now;
      press(ctx.window, ctx.document.querySelector('[data-xbox="A"]'));
      await flush();
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Xbox unreachable");
      assert.equal(banner.classList.contains("hidden"), false);
      assert.equal(banner.textContent, "Lamp hours high");
      now += 8001;
      emitHours(ctx, 4);
      assert.equal(notice.classList.contains("hidden"), true);
      assert.equal(notice.textContent, "");
      assert.equal(banner.classList.contains("hidden"), false);
      assert.equal(banner.textContent, "Lamp hours high");
    } finally {
      stop(ctx);
    }
  });

  it("clears a command notice when an activity starts", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        activity: "Play Xbox",
        extra: { "media_player.xbox": "on" },
        wsHooks: {
          onSend(msg) {
            if (msg.type === "call_service" && msg.domain === "remote") {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "Xbox unreachable" },
              };
            }
            return null;
          },
        },
      });
      press(ctx.window, ctx.document.querySelector('[data-xbox="A"]'));
      await flush();
      const banner = bannerOf(ctx);
      const notice = noticeOf(ctx);
      assert.equal(notice.textContent, "Xbox unreachable");
      press(ctx.window, ctx.document.querySelector('[data-script="watch_streaming"]'));
      await flush();
      assert.equal(notice.textContent, "");
      assert.equal(notice.classList.contains("hidden"), true);
      assert.equal(banner.textContent.includes("Xbox unreachable"), false);
      assert.equal(banner.classList.contains("hidden"), true);
      assert.equal(banner.textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("shows a failed activity start and hides progress after the start window", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        extra: { "media_player.tx_rz800": "off" },
        wsHooks: {
          onSend(msg) {
            if (msg.type === "call_service" && msg.domain === "script") {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "Script failed" },
              };
            }
            return null;
          },
        },
      });
      const realNow = ctx.window.Date.now.bind(ctx.window.Date);
      press(ctx.window, ctx.document.querySelector('[data-script="watch_streaming"]'));
      await flush();
      const banner = bannerOf(ctx);
      const notice = noticeOf(ctx);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Script failed");
      assert.equal(banner.textContent, "");
      ctx.window.Date.now = () => realNow() + 2500;
      emitHours(ctx, 5);
      const progress = ctx.document.getElementById("progress");
      assert.equal(progress.classList.contains("hidden"), true);
      assert.equal(notice.textContent, "Script failed");
      assert.equal(banner.textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("shows a volume slider failure and still applies the next receiver volume", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        wsHooks: {
          onSend(msg) {
            const level = msg.service_data && msg.service_data.volume_level;
            if (msg.type === "call_service" && msg.service === "volume_set" && Math.round(level * 100) === 55) {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "rejected" },
              };
            }
            return null;
          },
        },
      });
      const volume = ctx.document.getElementById("volume");
      assert.equal(volume.disabled, false);
      volume.value = "55";
      fire(ctx.window, volume, "input");
      fire(ctx.window, volume, "change");
      await flush();
      const notice = noticeOf(ctx);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Volume change failed.");
      assert.equal(bannerOf(ctx).textContent, "");
      assert.deepEqual(ctx.errors, []);
      ctx.FakeWebSocket.instances[0]._emit({
        type: "event",
        event: {
          c: {
            "media_player.tx_rz800": { "+": { a: { volume_level: 0.2 } } },
          },
        },
      });
      assert.equal(volume.value, "20");
    } finally {
      stop(ctx);
    }
  });

  it("shows the fixed volume notice when Home Assistant rejects mute", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        wsHooks: {
          onSend(msg) {
            if (msg.type === "call_service" && msg.service === "volume_mute") {
              return {
                id: msg.id,
                type: "result",
                success: false,
                error: { message: "raw ha text" },
              };
            }
            return null;
          },
        },
      });
      press(ctx.window, ctx.document.getElementById("mute"));
      await flush();
      const notice = noticeOf(ctx);
      assert.equal(notice.classList.contains("hidden"), false);
      assert.equal(notice.textContent, "Volume change failed.");
      assert.equal(bannerOf(ctx).textContent, "");
      assert.deepEqual(ctx.errors, []);
    } finally {
      stop(ctx);
    }
  });

  it("shows a volume failure for mute and step buttons while offline", async () => {
    let ctx;
    try {
      ctx = await bootApp();
      disconnect(ctx);
      const notice = noticeOf(ctx);
      for (const id of ["mute", "vol-up", "vol-down"]) {
        const button = ctx.document.getElementById(id);
        assert.equal(button.disabled, false, id);
        press(ctx.window, button);
        await flush();
        assert.equal(notice.classList.contains("hidden"), false, id);
        assert.equal(notice.textContent, "Volume change failed.", id);
        assert.equal(bannerOf(ctx).textContent, "", id);
        assert.deepEqual(ctx.errors, [], id);
      }
    } finally {
      stop(ctx);
    }
  });
});

describe("rejected access token", () => {
  const TOKEN_TEXT = "Home Assistant rejected the access token.";

  it("shows the rejected-token banner and the Offline button", async () => {
    let ctx;
    try {
      ctx = await bootApp();
      const sock = ctx.FakeWebSocket.instances.at(-1);
      sock._emit({ type: "auth_invalid" });
      const banner = bannerOf(ctx);
      const reconnect = ctx.document.getElementById("reconnect");
      assert.equal(banner.classList.contains("hidden"), false);
      assert.equal(banner.textContent, TOKEN_TEXT);
      assert.equal(reconnect.hidden, false);
      assert.equal(reconnect.textContent, "Offline");
      assert.equal(reconnect.classList.contains("down"), true);
    } finally {
      stop(ctx);
    }
  });

  it("keeps the rejected-token banner through close, render, and an hour", async () => {
    let ctx;
    try {
      ctx = await bootApp();
      let now = 5000000;
      ctx.window.Date.now = () => now;
      const sock = ctx.FakeWebSocket.instances.at(-1);
      sock._emit({ type: "auth_invalid" });
      sock.close();
      const banner = bannerOf(ctx);
      const reconnect = ctx.document.getElementById("reconnect");
      assert.equal(banner.textContent, TOKEN_TEXT);
      assert.equal(reconnect.hidden, false);
      ctx.window.__theater.render();
      now += 60 * 60 * 1000;
      ctx.window.__theater.render();
      assert.equal(banner.classList.contains("hidden"), false);
      assert.equal(banner.textContent, TOKEN_TEXT);
      assert.equal(reconnect.hidden, false);
      assert.equal(reconnect.textContent, "Offline");
      assert.equal(ctx.FakeWebSocket.instances.length, 1);
    } finally {
      stop(ctx);
    }
  });

  it("shows the rejected-token text ahead of the Home Assistant last error", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        extra: { "input_text.theater_last_error": "Lamp hours high" },
      });
      const banner = bannerOf(ctx);
      assert.equal(banner.textContent, "Lamp hours high");
      ctx.FakeWebSocket.instances.at(-1)._emit({ type: "auth_invalid" });
      assert.equal(banner.classList.contains("hidden"), false);
      assert.equal(banner.textContent, TOKEN_TEXT);
    } finally {
      stop(ctx);
    }
  });

  it("keeps the rejected-token banner when an activity fails", async () => {
    let ctx;
    try {
      ctx = await bootApp();
      const sock = ctx.FakeWebSocket.instances.at(-1);
      sock._emit({ type: "auth_invalid" });
      sock.close();
      press(ctx.window, ctx.document.querySelector('[data-script="watch_streaming"]'));
      await flush();
      assert.equal(bannerOf(ctx).textContent, TOKEN_TEXT);
      assert.equal(bannerOf(ctx).classList.contains("hidden"), false);
      assert.equal(noticeOf(ctx).classList.contains("hidden"), false);
      assert.equal(noticeOf(ctx).textContent, "Could not start activity.");
    } finally {
      stop(ctx);
    }
  });

  it("keeps the rejected-token banner when a pad command fails", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        activity: "Play Xbox",
        extra: { "media_player.xbox": "on" },
      });
      const sock = ctx.FakeWebSocket.instances.at(-1);
      sock._emit({ type: "auth_invalid" });
      sock.close();
      const button = ctx.document.querySelector('[data-xbox="A"]');
      assert.equal(button.disabled, false);
      press(ctx.window, button);
      await flush();
      assert.equal(noticeOf(ctx).classList.contains("hidden"), false);
      assert.equal(noticeOf(ctx).textContent, "Xbox command failed.");
      assert.equal(bannerOf(ctx).classList.contains("hidden"), false);
      assert.equal(bannerOf(ctx).textContent, TOKEN_TEXT);
    } finally {
      stop(ctx);
    }
  });

  it("hides the banner while retrying and shows it again if the token is rejected", async () => {
    let ctx;
    const auth = { mode: "ok" };
    try {
      ctx = await bootApp({
        wsHooks: {
          onSend(msg) {
            if (msg.type === "auth" && auth.mode === "hold") return false;
            return null;
          },
        },
      });
      const first = ctx.FakeWebSocket.instances.at(-1);
      first._emit({ type: "auth_invalid" });
      assert.equal(bannerOf(ctx).textContent, TOKEN_TEXT);
      auth.mode = "hold";
      const before = ctx.FakeWebSocket.instances.length;
      ctx.document.getElementById("reconnect").click();
      assert.equal(ctx.FakeWebSocket.instances.length, before + 1);
      assert.equal(bannerOf(ctx).classList.contains("hidden"), true);
      assert.equal(bannerOf(ctx).textContent, "");
      assert.equal(ctx.document.getElementById("reconnect").hidden, true);
      const retry = ctx.FakeWebSocket.instances.at(-1);
      await flush();
      retry._emit({ type: "auth_invalid" });
      assert.equal(bannerOf(ctx).classList.contains("hidden"), false);
      assert.equal(bannerOf(ctx).textContent, TOKEN_TEXT);
      assert.equal(ctx.document.getElementById("reconnect").hidden, false);
      assert.equal(ctx.document.getElementById("reconnect").textContent, "Offline");
      ctx.document.getElementById("reconnect").click();
      const again = ctx.FakeWebSocket.instances.at(-1);
      await flush();
      again._emit({ type: "auth_ok" });
      await flush();
      const reconnect = ctx.document.getElementById("reconnect");
      assert.equal(reconnect.textContent, "Live");
      assert.equal(reconnect.hidden, true);
      assert.equal(bannerOf(ctx).classList.contains("hidden"), true);
      assert.equal(bannerOf(ctx).textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("does not redraw on the tick while the token is rejected", async () => {
    let ctx;
    try {
      ctx = await bootApp();
      ctx.FakeWebSocket.instances.at(-1)._emit({ type: "auth_invalid" });
      const pill = ctx.document.querySelector("#status [data-device]");
      assert.ok(pill);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(pill.isConnected, true);
      assert.equal(bannerOf(ctx).textContent, TOKEN_TEXT);
    } finally {
      stop(ctx);
    }
  });
});

describe("settings cache footnote", () => {
  it("leaves the footnote empty when the page has no app.js script tag", async () => {
    let ctx;
    try {
      ctx = await bootApp();
      assert.equal(ctx.document.getElementById("settings-cache").textContent, "");
    } finally {
      stop(ctx);
    }
  });

  it("shows the cache generation from the loaded app.js script", async () => {
    let ctx;
    try {
      const html = readPwa("index.html")
        .replace(/<script[\s\S]*?<\/script>/g, "")
        .replace("</body>", '<script src="app.js?v=115"></script></body>');
      ctx = await bootApp({ html });
      assert.equal(ctx.document.getElementById("settings-cache").textContent, "v115");
    } finally {
      stop(ctx);
    }
  });
});
