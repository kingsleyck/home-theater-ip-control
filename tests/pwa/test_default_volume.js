"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { bootApp, defaultStates, fire, flush, press } = require("./harness");

const AVR = "media_player.tx_rz800";

function stop(ctx) {
  if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
  if (ctx && ctx.window) ctx.window.close();
}

function volumeSets(ctx) {
  const levels = [];
  for (const sock of ctx.FakeWebSocket.instances) {
    for (const msg of sock.sent || []) {
      if (msg.type === "call_service" && msg.service === "volume_set") {
        levels.push(msg.service_data && msg.service_data.volume_level);
      }
    }
  }
  return levels;
}

function setAvr(ctx, state) {
  ctx.FakeWebSocket.instances.at(-1)._emit({
    type: "event",
    event: { c: { [AVR]: { "+": { s: state } } } },
  });
}

function disconnect(ctx) {
  const sock = ctx.FakeWebSocket.instances.at(-1);
  sock.close();
  ctx.window.__theater.clearReconnectTimer();
  return sock;
}

async function reconnect(ctx) {
  ctx.window.__theater.ensureConnected();
  await flush();
}

describe("default receiver volume", () => {
  it("does not set the volume when the page opens with the receiver on", async () => {
    let ctx;
    try {
      ctx = await bootApp({ extra: { [AVR]: "on" } });
      assert.deepEqual(volumeSets(ctx), []);
    } finally {
      stop(ctx);
    }
  });

  it("sets the stored default once when the receiver turns on", async () => {
    let ctx;
    try {
      ctx = await bootApp({
        extra: { [AVR]: "off" },
        beforeApp(window) {
          window.localStorage.setItem("theater.defaultVolume", "37");
        },
      });
      assert.deepEqual(volumeSets(ctx), []);
      setAvr(ctx, "on");
      await flush();
      assert.deepEqual(volumeSets(ctx), [0.37]);
    } finally {
      stop(ctx);
    }
  });

  it("sets 50 when nothing is stored", async () => {
    let ctx;
    try {
      ctx = await bootApp({ extra: { [AVR]: "off" } });
      setAvr(ctx, "on");
      await flush();
      assert.deepEqual(volumeSets(ctx), [0.5]);
    } finally {
      stop(ctx);
    }
  });

  it("sets the default when the receiver leaves standby", async () => {
    let ctx;
    try {
      ctx = await bootApp({ extra: { [AVR]: "standby" } });
      assert.deepEqual(volumeSets(ctx), []);
      setAvr(ctx, "on");
      await flush();
      assert.deepEqual(volumeSets(ctx), [0.5]);
    } finally {
      stop(ctx);
    }
  });

  it("does not set the volume across unavailable, unknown, or a missing entity", async () => {
    let on;
    try {
      on = await bootApp({ extra: { [AVR]: "on" } });
      setAvr(on, "unavailable");
      setAvr(on, "on");
      assert.deepEqual(volumeSets(on), [], "unavailable");
      setAvr(on, "unknown");
      setAvr(on, "on");
      assert.deepEqual(volumeSets(on), [], "unknown");
    } finally {
      stop(on);
    }
    let missing;
    try {
      missing = await bootApp({
        states: defaultStates("Idle").filter((entity) => entity.entity_id !== AVR),
      });
      assert.deepEqual(volumeSets(missing), []);
      setAvr(missing, "on");
      await flush();
      assert.deepEqual(volumeSets(missing), []);
    } finally {
      stop(missing);
    }
  });

  it("sets the default again on the next power cycle", async () => {
    let ctx;
    try {
      ctx = await bootApp({ extra: { [AVR]: "off" } });
      setAvr(ctx, "on");
      setAvr(ctx, "off");
      setAvr(ctx, "on");
      await flush();
      assert.deepEqual(volumeSets(ctx), [0.5, 0.5]);
    } finally {
      stop(ctx);
    }
  });

  it("does not set the volume when a live receiver reconnects", async () => {
    let ctx;
    const picture = { avr: "on" };
    try {
      ctx = await bootApp({
        states: () => defaultStates("Idle", { [AVR]: picture.avr }),
      });
      assert.deepEqual(volumeSets(ctx), []);
      ctx.FakeWebSocket.instances.at(-1).close();
      await new Promise((resolve) => setTimeout(resolve, 30));
      await flush();
      assert.deepEqual(volumeSets(ctx), []);
    } finally {
      stop(ctx);
    }
  });

  it("sets the default when the receiver turns on across a reconnect", async () => {
    let ctx;
    const picture = { avr: "off" };
    try {
      ctx = await bootApp({
        states: () => defaultStates("Idle", { [AVR]: picture.avr }),
      });
      assert.deepEqual(volumeSets(ctx), []);
      picture.avr = "on";
      ctx.FakeWebSocket.instances.at(-1).close();
      await new Promise((resolve) => setTimeout(resolve, 30));
      await flush();
      assert.deepEqual(volumeSets(ctx), [0.5]);
    } finally {
      stop(ctx);
    }
  });

  it("sends the default after a volume drag ends", async () => {
    let ctx;
    try {
      ctx = await bootApp({ extra: { [AVR]: "off" } });
      const volume = ctx.document.getElementById("volume");
      volume.value = "30";
      fire(ctx.window, volume, "input");
      setAvr(ctx, "on");
      assert.deepEqual(volumeSets(ctx), []);
      fire(ctx.window, volume, "change");
      await flush();
      ctx.window.__theater.render();
      await flush();
      assert.deepEqual(volumeSets(ctx), [0.3, 0.5]);
    } finally {
      stop(ctx);
    }
  });

  it("retries the default after the send fails offline", async () => {
    let ctx;
    const picture = { avr: "off" };
    try {
      ctx = await bootApp({
        states: () => defaultStates("Idle", { [AVR]: picture.avr }),
      });
      disconnect(ctx);
      picture.avr = "on";
      ctx.window.__theater.applyEntityDiff({ a: { [AVR]: { s: "on" } } });
      ctx.window.__theater.render();
      await flush();
      assert.deepEqual(volumeSets(ctx), []);
      await reconnect(ctx);
      assert.deepEqual(volumeSets(ctx), [0.5]);
    } finally {
      stop(ctx);
    }
  });

  it("applies a settings change and a reset while the receiver is on", async () => {
    let changed;
    try {
      changed = await bootApp({ extra: { [AVR]: "on" } });
      assert.deepEqual(volumeSets(changed), []);
      const slider = changed.document.getElementById("settings-default-volume");
      slider.value = "37";
      fire(changed.window, slider, "input");
      changed.window.__theater.render();
      await flush();
      assert.deepEqual(volumeSets(changed), [0.37]);
    } finally {
      stop(changed);
    }
    let reset;
    try {
      reset = await bootApp({ extra: { [AVR]: "on" } });
      press(reset.window, reset.document.getElementById("settings-clear-default-volume"));
      reset.window.__theater.render();
      await flush();
      assert.deepEqual(volumeSets(reset), [0.5]);
    } finally {
      stop(reset);
    }
  });
});
