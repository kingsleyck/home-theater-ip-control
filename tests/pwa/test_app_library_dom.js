"use strict";

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { bootApp, press, fire, flush } = require("./harness");

const XBOX = "media_player.xbox";
const ATV = "media_player.apple_tv";

const running = [];
afterEach(() => {
  while (running.length) {
    const ctx = running.pop();
    if (ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
    ctx.window.close();
  }
});

function browseResult(msg) {
  if (msg.type !== "media_player/browse_media") return null;
  const entity = String(msg.entity_id || "");
  if (entity === XBOX) {
    return {
      id: msg.id,
      type: "result",
      success: true,
      result: {
        children: [
          { can_play: true, media_content_id: "APP-NETFLIX", title: "Netflix", thumbnail: "/api/media/netflix", media_content_type: "app" },
          { can_play: true, media_content_id: "APP-DISNEY", title: "Disney", thumbnail: "/api/media/disney", media_content_type: "app" },
          { can_play: true, media_content_id: "APP-HIDDEN", title: "Hidden", thumbnail: "/api/media/hidden", media_content_type: "app" },
        ],
      },
    };
  }
  if (entity === ATV) {
    return {
      id: msg.id,
      type: "result",
      success: true,
      result: {
        children: [
          {
            media_content_id: "apps",
            title: "Apps",
            media_content_type: "apps",
            can_expand: true,
            children: [
              { media_content_type: "app", media_content_id: "com.netflix", title: "Netflix" },
              { media_content_type: "app", media_content_id: "com.disney", title: "Disney" },
              { media_content_type: "app", media_content_id: "com.hidden", title: "Hidden" },
            ],
          },
        ],
      },
    };
  }
  return null;
}

async function bootLibrary() {
  const ctx = await bootApp({
    extra: {
      [XBOX]: "on",
      [ATV]: "on",
    },
    beforeApp(view) {
      view.localStorage.setItem("theater.xboxFavoriteApps", "[]");
      view.localStorage.setItem("theater.xboxAppBlacklist", "[]");
      view.localStorage.setItem("theater.appletvFavoriteApps", "[]");
      view.localStorage.setItem("theater.appletvAppBlacklist", "[]");
    },
    wsHooks: { onSend: browseResult },
  });
  running.push(ctx);
  await flush();
  assert.deepEqual(ctx.errors, []);
  return ctx;
}

function socket(ctx) {
  const instances = ctx.FakeWebSocket.instances;
  assert.ok(instances.length, "expected a Home Assistant websocket");
  return instances[instances.length - 1];
}

function playMedia(ctx, entity) {
  return socket(ctx).sent.filter((msg) => (
    msg.type === "call_service"
    && msg.domain === "media_player"
    && msg.service === "play_media"
    && msg.service_data
    && msg.service_data.entity_id === entity
  ));
}

function doubleTap(ctx, el) {
  press(ctx.window, el);
  fire(ctx.window, el, "pointerup");
  press(ctx.window, el);
  fire(ctx.window, el, "pointerup");
}

function ids(root, attr) {
  return [...root.querySelectorAll(`[${attr}]`)].map((el) => el.getAttribute(attr));
}

describe("app library through the DOM", () => {
  it("shows an Xbox catalog tile and hides the sheet on back", async () => {
    const ctx = await bootLibrary();
    const open = ctx.document.getElementById("open-xbox-apps");
    const sheet = ctx.document.getElementById("xbox-apps-sheet");
    assert.equal(open.disabled, false);
    assert.equal(sheet.classList.contains("hidden"), true);
    press(ctx.window, open);
    await flush();
    assert.equal(sheet.classList.contains("hidden"), false);
    const tile = ctx.document.querySelector("#xbox-apps-grid [data-xbox-app='APP-NETFLIX']");
    assert.ok(tile, "catalog app should be a tile");
    assert.equal(tile.getAttribute("aria-label"), "Netflix");
    press(ctx.window, ctx.document.getElementById("xbox-apps-back"));
    assert.equal(sheet.classList.contains("hidden"), true);
  });

  it("launches an Xbox tile once, on the second tap", async () => {
    const ctx = await bootLibrary();
    press(ctx.window, ctx.document.getElementById("open-xbox-apps"));
    await flush();
    const tile = ctx.document.querySelector("#xbox-apps-grid [data-xbox-app='APP-NETFLIX']");
    const before = playMedia(ctx, XBOX).length;
    press(ctx.window, tile);
    fire(ctx.window, tile, "pointerup");
    fire(ctx.window, tile, "click");
    assert.equal(playMedia(ctx, XBOX).length, before);
    press(ctx.window, tile);
    fire(ctx.window, tile, "pointerup");
    const sent = playMedia(ctx, XBOX);
    assert.equal(sent.length, before + 1);
    assert.equal(sent[sent.length - 1].service_data.media_content_id, "APP-NETFLIX");
    assert.equal(sent[sent.length - 1].service_data.media_content_type, "app");
    assert.equal(ctx.document.getElementById("xbox-apps-sheet").classList.contains("hidden"), true);
  });

  it("adds an Xbox favorite from the library and moves it", async () => {
    const ctx = await bootLibrary();
    const picker = ctx.document.getElementById("xbox-library-picker");
    const list = ctx.document.getElementById("xbox-favorites-list");
    assert.equal(picker.classList.contains("hidden"), true);
    press(ctx.window, ctx.document.getElementById("xbox-favorites-add"));
    await flush();
    assert.equal(picker.classList.contains("hidden"), false);
    const netflix = picker.querySelector("[data-lib-id='APP-NETFLIX']");
    const disney = picker.querySelector("[data-lib-id='APP-DISNEY']");
    doubleTap(ctx, netflix);
    assert.equal(picker.classList.contains("hidden"), false);
    assert.equal(netflix.classList.contains("selected"), true);
    assert.equal(netflix.getAttribute("aria-pressed"), "true");
    assert.deepEqual(ids(list, "data-product-id"), ["APP-NETFLIX"]);
    doubleTap(ctx, disney);
    assert.deepEqual(ids(list, "data-product-id"), ["APP-NETFLIX", "APP-DISNEY"]);
    const down = list.querySelector("[data-product-id='APP-NETFLIX'] [data-fav-move='down']");
    assert.equal(down.disabled, false);
    press(ctx.window, down);
    assert.deepEqual(ids(list, "data-product-id"), ["APP-DISNEY", "APP-NETFLIX"]);
  });

  it("omits a blacklisted Xbox app from the Apps sheet", async () => {
    const ctx = await bootLibrary();
    press(ctx.window, ctx.document.getElementById("open-xbox-apps"));
    await flush();
    assert.ok(ctx.document.querySelector("#xbox-apps-grid [data-xbox-app='APP-HIDDEN']"));
    const picker = ctx.document.getElementById("xbox-blacklist-picker");
    press(ctx.window, ctx.document.getElementById("xbox-blacklist-add"));
    await flush();
    assert.equal(picker.classList.contains("hidden"), false);
    const hidden = picker.querySelector("[data-bl-id='APP-HIDDEN']");
    doubleTap(ctx, hidden);
    assert.equal(hidden.classList.contains("selected"), true);
    assert.deepEqual(ids(ctx.document.getElementById("xbox-blacklist-list"), "data-product-id"), ["APP-HIDDEN"]);
    assert.equal(ctx.document.querySelector("#xbox-apps-grid [data-xbox-app='APP-HIDDEN']"), null);
    assert.ok(ctx.document.querySelector("#xbox-apps-grid [data-xbox-app='APP-NETFLIX']"));
  });

  it("shows an Apple TV catalog tile and hides the sheet on back", async () => {
    const ctx = await bootLibrary();
    const open = ctx.document.getElementById("open-appletv-apps");
    const sheet = ctx.document.getElementById("appletv-apps-sheet");
    assert.equal(open.disabled, false);
    assert.equal(sheet.classList.contains("hidden"), true);
    press(ctx.window, open);
    await flush();
    assert.equal(sheet.classList.contains("hidden"), false);
    const tile = ctx.document.querySelector("#appletv-apps-grid [data-atv-app='com.netflix']");
    assert.ok(tile, "catalog app should be a tile");
    assert.equal(tile.getAttribute("aria-label"), "Netflix");
    press(ctx.window, ctx.document.getElementById("appletv-apps-back"));
    assert.equal(sheet.classList.contains("hidden"), true);
  });

  it("launches an Apple TV tile once, on the second tap", async () => {
    const ctx = await bootLibrary();
    press(ctx.window, ctx.document.getElementById("open-appletv-apps"));
    await flush();
    const tile = ctx.document.querySelector("#appletv-apps-grid [data-atv-app='com.netflix']");
    const before = playMedia(ctx, ATV).length;
    press(ctx.window, tile);
    fire(ctx.window, tile, "pointerup");
    fire(ctx.window, tile, "click");
    assert.equal(playMedia(ctx, ATV).length, before);
    press(ctx.window, tile);
    fire(ctx.window, tile, "pointerup");
    const sent = playMedia(ctx, ATV);
    assert.equal(sent.length, before + 1);
    assert.equal(sent[sent.length - 1].service_data.media_content_id, "com.netflix");
    assert.equal(sent[sent.length - 1].service_data.media_content_type, "app");
    assert.equal(ctx.document.getElementById("appletv-apps-sheet").classList.contains("hidden"), true);
  });

  it("adds an Apple TV favorite from the library and moves it", async () => {
    const ctx = await bootLibrary();
    const picker = ctx.document.getElementById("appletv-library-picker");
    const list = ctx.document.getElementById("appletv-favorites-list");
    assert.equal(picker.classList.contains("hidden"), true);
    press(ctx.window, ctx.document.getElementById("appletv-favorites-add"));
    await flush();
    assert.equal(picker.classList.contains("hidden"), false);
    const netflix = picker.querySelector("[data-atv-lib-id='com.netflix']");
    const disney = picker.querySelector("[data-atv-lib-id='com.disney']");
    doubleTap(ctx, netflix);
    const picked = picker.querySelector("[data-atv-lib-id='com.netflix']");
    assert.equal(picker.classList.contains("hidden"), false);
    assert.equal(picked.classList.contains("selected"), true);
    assert.equal(picked.getAttribute("aria-pressed"), "true");
    assert.deepEqual(ids(list, "data-bundle-id"), ["com.netflix"]);
    doubleTap(ctx, disney);
    assert.deepEqual(ids(list, "data-bundle-id"), ["com.netflix", "com.disney"]);
    const down = list.querySelector("[data-bundle-id='com.netflix'] [data-atv-fav-move='down']");
    assert.equal(down.disabled, false);
    press(ctx.window, down);
    assert.deepEqual(ids(list, "data-bundle-id"), ["com.disney", "com.netflix"]);
  });

  it("omits a blacklisted Apple TV app from the Apps sheet", async () => {
    const ctx = await bootLibrary();
    press(ctx.window, ctx.document.getElementById("open-appletv-apps"));
    await flush();
    assert.ok(ctx.document.querySelector("#appletv-apps-grid [data-atv-app='com.hidden']"));
    const picker = ctx.document.getElementById("appletv-blacklist-picker");
    press(ctx.window, ctx.document.getElementById("appletv-blacklist-add"));
    await flush();
    assert.equal(picker.classList.contains("hidden"), false);
    const hidden = picker.querySelector("[data-atv-bl-id='com.hidden']");
    doubleTap(ctx, hidden);
    const blocked = picker.querySelector("[data-atv-bl-id='com.hidden']");
    assert.equal(blocked.classList.contains("selected"), true);
    assert.deepEqual(ids(ctx.document.getElementById("appletv-blacklist-list"), "data-bundle-id"), ["com.hidden"]);
    assert.equal(ctx.document.querySelector("#appletv-apps-grid [data-atv-app='com.hidden']"), null);
    assert.ok(ctx.document.querySelector("#appletv-apps-grid [data-atv-app='com.netflix']"));
  });
});
