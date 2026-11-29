"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bootApp, bootDom, flush, fire } = require("./harness");

function matchOnly(part) {
  return (query) => ({ matches: !!(part && query.includes(part)), media: query });
}

function ptr(window, el, type, props) {
  return fire(window, el, type, Object.assign({
    pointerType: "touch",
    button: 0,
    clientX: 8,
    clientY: 8,
  }, props));
}

function doubleTap(window, el) {
  ptr(window, el, "pointerdown");
  ptr(window, el, "pointerup");
  ptr(window, el, "pointerdown");
  ptr(window, el, "pointerup");
}

function installCanvas(window, mode) {
  const orig = window.document.createElement.bind(window.document);
  let contexts = 0;
  window.document.createElement = function (tag) {
    if (String(tag).toLowerCase() !== "canvas") return orig(tag);
    const canvas = orig("canvas");
    contexts += 1;
    canvas.getContext = () => {
      if (mode === "noctx") return null;
      if (mode === "ctxOnce" && contexts > 1) return null;
      return {
        drawImage() {
          if (mode === "drawThrow") throw new Error("draw");
        },
        getImageData(_x, _y, w, h) {
          if (mode === "dataThrow") throw new Error("data");
          const data = new Uint8ClampedArray(w * h * 4);
          for (let y = 0; y < h; y += 1) {
            for (let x = 0; x < w; x += 1) {
              const i = (y * w + x) * 4;
              const ink = mode === "ink" && x > 4 && y > 4 && x < w - 4 && y < h - 4;
              data[i] = ink ? 240 : 0;
              data[i + 1] = 0;
              data[i + 2] = 0;
              data[i + 3] = mode === "clear" ? 0 : 255;
            }
          }
          return { data };
        },
      };
    };
    canvas.toDataURL = () => {
      if (mode === "urlThrow") throw new Error("url");
      if (mode === "sameUrl") return "http://example/logo.png";
      return "data:image/png;base64,xx";
    };
    return canvas;
  };
}

function same(actual, expected) {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}

function fakeImg(window, w, h, src) {
  const img = window.document.createElement("img");
  Object.defineProperty(img, "naturalWidth", { get() { return w; } });
  Object.defineProperty(img, "naturalHeight", { get() { return h; } });
  Object.defineProperty(img, "complete", { configurable: true, get() { return w > 0; } });
  if (src) img.src = src;
  return img;
}

async function boot(options) {
  const ctx = await bootApp(options);
  assert.equal(ctx.errors.length, 0, String(ctx.errors[0]));
  return ctx;
}

test("app helpers, catalogs, sheets, and render branches", async (hook) => {
  let ctx;
  hook.after(() => {
    if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
  });
  ctx = await boot({
    extra: {
      "media_player.xbox": {
        state: "playing",
        attributes: {
          media_title: "A very long media title",
          media_content_type: "game",
          media_artist: "Artist",
          media_duration: 90,
          media_position: 10,
          media_position_updated_at: new Date(Date.now() - 2000).toISOString(),
          entity_picture: "/api/media/cover",
          volume_level: 0.2,
        },
      },
      "media_player.panasonic_bluray": {
        state: "paused",
        attributes: { media_album_name: "Album", media_content_type: "movie", entity_picture: "https://cdn.example/a.jpg" },
      },
      "media_player.apple_tv": {
        state: "idle",
        attributes: {
          app_name: "TV",
          source_list: ["", "Netflix"],
          media_content_type: "app",
          media_channel: "One",
          entity_picture_local: "not-a-url",
        },
      },
    },
  });
  const { window } = ctx;
  const { document } = window;
  const t = window.__theater;
  const CFG = window.THEATER_CONFIG;

  window.history.pushState({}, "", "/local/theater/");
  assert.equal(t.defaultHaUrl(), window.location.origin);
  window.history.pushState({}, "", "/");
  assert.equal(t.defaultHaUrl(), "http://homeassistant.local");
  CFG.haUrl = "https://ha.example/base/";
  t.finishBoot();
  assert.equal(t.apiBase(), "https://ha.example/base");
  assert.match(t.wsUrl(), /^wss:/);
  CFG.haUrl = "http://homeassistant.local";
  t.finishBoot();
  assert.match(t.wsUrl(), /^ws:\/\//);

  t.setLive(true);
  t.setLive(false);
  window.__theaterReconnect = 3;
  const sock = window.WebSocket.instances[0];
  sock.close();
  await flush(20);
  t.setLive(false);

  await t.send({ type: "ping" }).catch(() => {});
  const current = window.WebSocket.instances.at(-1);
  current.readyState = window.WebSocket.CLOSED;
  await assert.rejects(t.send({ type: "call_service", domain: "script", service: "turn_on" }));
  await assert.rejects(t.callService("script", "turn_on", { entity_id: "script.x" }, false));
  await assert.rejects(t.callService("light", "turn_on", {}, false));
  t.connectWs();
  await flush(8);
  t.callService("media_player", "volume_set", { entity_id: CFG.roles.avr, volume_level: 0.4 });
  t.callService("media_player", "volume_mute", { entity_id: CFG.roles.avr });
  await flush(8);

  t.applyEntityDiff({
    a: {
      "sensor.added": { s: "on", a: { media_title: "N" } },
      "sensor.added2": { state: "off", attributes: { k: 1 } },
    },
    c: {
      [CFG.roles.xbox]: {
        "+": { s: "playing", a: { media_title: "Halo", drop: null, keep: 1 }, attributes: { app_name: "Halo" } },
        "-": { a: ["media_album_name", "keep"] },
      },
      "sensor.partial": { "+": { state: "on" } },
      "sensor.added": { "+": {} },
    },
    r: ["sensor.added2"],
  });
  t.applyEntityDiff({});
  t.handleMessage({ data: JSON.stringify({ type: "event" }) });
  t.handleMessage({
    data: JSON.stringify({
      type: "event",
      event: { c: { [CFG.roles.avr]: { "+": { a: { is_volume_muted: true } } } } },
    }),
  });
  try { t.handleMessage({ data: "{" }); } catch (_) {}

  assert.equal(t.isOn(""), false);
  assert.equal(t.isOn("OFF"), false);
  assert.equal(t.isOn("standby"), false);
  assert.equal(t.isOn("playing"), true);
  assert.equal(t.isAvrOn(null), false);
  assert.equal(t.isAvrOn("on"), true);
  assert.equal(t.isAvrOn("PLAYING"), true);
  assert.equal(t.isAvrOn({ state: "paused" }), true);
  assert.equal(t.isAvrOn({ state: "idle" }), true);
  assert.equal(t.isAvrOn("off"), false);
  assert.equal(t.xboxTextCommand(null), "");
  assert.equal(t.xboxTextCommand("  "), "");
  assert.equal(t.xboxTextCommand("A"), "text:A");
  assert.equal(t.xboxTextCommand("Hello"), "Hello");

  const store = window.localStorage;
  same(t.readJsonStorage("missing", { apps: [] }), { apps: [] });
  store.setItem("bad", "{");
  assert.equal(t.readJsonStorage("bad", 1), 1);
  store.setItem("ok", "[1]");
  same(t.readJsonStorage("ok", []), [1]);
  const storageProto = Object.getPrototypeOf(store);
  const savedStorage = {
    getItem: storageProto.getItem,
    setItem: storageProto.setItem,
    removeItem: storageProto.removeItem,
  };
  storageProto.getItem = () => { throw new Error("full"); };
  storageProto.setItem = () => { throw new Error("full"); };
  storageProto.removeItem = () => { throw new Error("full"); };
  t.writeJsonStorage("k", { a: 1 });
  assert.equal(t.readJsonStorage("k", 7), 7);
  t.setDefaultVolume(null);
  t.getBlacklistApps();
  t.getAtvBlacklist();
  storageProto.getItem = savedStorage.getItem;
  storageProto.setItem = savedStorage.setItem;
  storageProto.removeItem = savedStorage.removeItem;
  t.setDefaultVolume(null);
  t.setDefaultVolume("");
  assert.equal(t.getDefaultVolume(), 50);
  storageProto.getItem = (key) => (key === "theater.defaultVolume" ? "" : null);
  assert.equal(t.getDefaultVolume(), 50);
  storageProto.getItem = () => "nope";
  assert.equal(t.getDefaultVolume(), 50);
  storageProto.getItem = () => "-4";
  assert.equal(t.getDefaultVolume(), 0);
  storageProto.getItem = () => "140.2";
  assert.equal(t.getDefaultVolume(), 100);
  storageProto.getItem = () => "42";
  assert.equal(t.getDefaultVolume(), 42);
  storageProto.getItem = savedStorage.getItem;
  storageProto.setItem = savedStorage.setItem;
  storageProto.removeItem = savedStorage.removeItem;
  t.setDefaultVolume(-2);
  t.setDefaultVolume(150);
  t.setDefaultVolume(33);
  t.setFavoriteApps(null);
  t.setFavoriteApps([{ productId: "" }, null, { productId: "APP1", label: "Netflix" }, { productId: "APP1", label: "dup" }]);
  assert.equal(t.getFavoriteApps().length, 2);
  store.setItem("theater.xboxFavoriteApps", "{\"no\":true}");
  same(t.getFavoriteApps(), []);
  store.removeItem("theater.xboxAppBlacklist");
  assert.ok(t.getBlacklistApps().length >= 1);
  store.setItem("theater.xboxAppBlacklist", "{");
  assert.ok(t.getBlacklistApps().some((a) => a.productId));
  store.setItem("theater.xboxAppBlacklist", "{\"a\":1}");
  same(t.getBlacklistApps(), []);
  store.setItem("theater.xboxAppBlacklist", "[null,{\"productId\":\"HID\"}]");
  assert.equal(t.blacklistedProductIds().has("HID"), true);
  t.setBlacklistApps(null);
  t.setBlacklistApps([{ productId: "HID", label: "Hidden" }]);
  store.removeItem("theater.xboxAppCatalog");
  same(t.getXboxAppCatalog(), { fetchedAt: 0, apps: [] });
  store.setItem("theater.xboxAppCatalog", "null");
  same(t.getXboxAppCatalog().apps, []);
  store.setItem("theater.xboxAppCatalog", "{\"apps\":1}");
  same(t.getXboxAppCatalog().apps, []);
  t.setXboxAppCatalog(null);
  t.setXboxAppCatalog([
    { productId: "APP1", label: "netflix", thumbnail: "/api/media/n", media_content_type: "app" },
    { productId: "GAME", label: "Halo", thumbnail: "/t", media_content_type: "game" },
    { productId: "HID", label: "Hidden", thumbnail: "/h", media_content_type: "app" },
    { productId: "BARE", label: "Bare", thumbnail: "", media_content_type: "app" },
    null,
  ]);

  t.flattenBrowseMedia(null, [], new Set());
  t.flattenBrowseMedia("x", [], new Set());
  const seen = new Set();
  const out = [];
  t.flattenBrowseMedia({
    can_play: true,
    media_content_id: "Home",
    title: "Home",
    children: "nope",
  }, out, seen);
  t.flattenBrowseMedia({
    can_play: true,
    media_content_id: "APP1",
    title: "  ",
    thumbnail: "/api/x",
    children: [null, { can_play: false, media_content_id: "TV", title: "TV" }, { can_play: true, media_content_id: "APP1", title: "Again" }],
  }, out, seen);
  assert.equal(t.isSwitcherApp(null), false);
  assert.equal(t.isSwitcherApp({ productId: "X" }), false);
  assert.equal(t.isSwitcherApp({ productId: "GAME", thumbnail: "/t", media_content_type: "game" }), false);
  assert.equal(t.isSwitcherApp({ productId: "HID", thumbnail: "/h" }), false);
  assert.equal(t.isSwitcherApp({ productId: "APP9", thumbnail: "  " }), false);
  assert.equal(t.isSwitcherApp({ productId: "APP1", thumbnail: "/api/x", media_content_type: "channel" }), true);
  const targets = [];
  t.expandableBrowseTargets(null, targets, new Set());
  t.expandableBrowseTargets({ media_content_type: "game", media_content_id: "G", can_expand: true }, targets, new Set());
  t.expandableBrowseTargets({
    can_expand: true,
    media_content_id: "folder",
    media_content_type: "apps",
    children: [{ can_expand: true, media_content_id: "folder", media_content_type: "apps" }, { can_expand: false }],
  }, targets, new Set());
  assert.equal(t.appThumbSrc(""), "");
  assert.match(t.appThumbSrc("/api/media/n"), /media-art/);
  assert.equal(t.appThumbSrc("https://cdn.example/a.png"), "https://cdn.example/a.png");
  assert.match(t.appTileArt({ label: "" }), /app-mono/);
  assert.match(t.appTileArt({ label: "N", thumbnail: "/api/n" }), /<img/);
  t.bindArtFallback(null);
  const host = document.createElement("div");
  host.innerHTML = "<img data-fallback='' src='x'><img data-fallback='Z' src='y'>";
  document.body.appendChild(host);
  t.bindArtFallback(host);
  host.querySelectorAll("img").forEach((img) => img.dispatchEvent(new window.Event("error")));
  assert.equal(host.querySelectorAll(".app-mono").length, 2);

  assert.equal(t.measureLogoBounds({ naturalWidth: 0, naturalHeight: 10 }), null);
  installCanvas(window, "noctx");
  assert.equal(t.measureLogoBounds(fakeImg(window, 12, 12)), null);
  installCanvas(window, "drawThrow");
  assert.equal(t.measureLogoBounds(fakeImg(window, 12, 12)), null);
  installCanvas(window, "dataThrow");
  assert.equal(t.measureLogoBounds(fakeImg(window, 12, 12)), null);
  installCanvas(window, "clear");
  assert.ok(t.measureLogoBounds(fakeImg(window, 16, 20)));
  installCanvas(window, "flat");
  assert.ok(t.measureLogoBounds(fakeImg(window, 500, 30)));
  installCanvas(window, "ink");
  const bounds = t.measureLogoBounds(fakeImg(window, 40, 40));
  assert.ok(bounds && bounds.hits !== 0);
  assert.equal(t.cropLogoNormalized(fakeImg(window, 0, 0), 1, 1), null);
  installCanvas(window, "ctxOnce");
  assert.equal(t.cropLogoNormalized(fakeImg(window, 24, 24), 0.5, 1.2), null);
  installCanvas(window, "urlThrow");
  assert.equal(t.cropLogoNormalized(fakeImg(window, 24, 24), 4, 4), null);
  installCanvas(window, "ink");
  assert.match(t.cropLogoNormalized(fakeImg(window, 24, 24), 0.4, 1.1) || "", /^data:image/);

  const pendingImg = fakeImg(window, 0, 0);
  Object.defineProperty(pendingImg, "complete", { get() { return false; } });
  const waited = t.waitForImage(pendingImg);
  pendingImg.dispatchEvent(new window.Event("load"));
  await waited;
  const errImg = fakeImg(window, 0, 0);
  Object.defineProperty(errImg, "complete", { get() { return false; } });
  const waitedErr = t.waitForImage(errImg);
  errImg.dispatchEvent(new window.Event("error"));
  await waitedErr;
  await t.waitForImage(fakeImg(window, 8, 8));

  const grid = document.createElement("div");
  document.body.appendChild(grid);
  t.normalizeSwitcherTileCrops(null);
  t.normalizeSwitcherTileCrops(grid);
  const emptyImg = fakeImg(window, 0, 0, "http://example/empty.png");
  grid.appendChild(emptyImg);
  t.normalizeSwitcherTileCrops(grid);
  await flush(4);
  grid.innerHTML = "";
  installCanvas(window, "noctx");
  grid.appendChild(fakeImg(window, 30, 30, "http://example/none.png"));
  t.normalizeSwitcherTileCrops(grid);
  await flush(6);
  grid.innerHTML = "";
  installCanvas(window, "sameUrl");
  const logo = fakeImg(window, 30, 30, "http://example/logo.png");
  grid.appendChild(logo);
  t.normalizeSwitcherTileCrops(grid);
  await flush(6);
  logo.src = "http://example/logo.png";
  t.normalizeSwitcherTileCrops(grid);
  await flush(6);
  installCanvas(window, "ink");
  const logo2 = fakeImg(window, 30, 30, "http://example/other.png");
  grid.appendChild(logo2);
  t.normalizeSwitcherTileCrops(grid);
  await flush(6);

  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "on", a: {} } } });
  assert.equal(t.xboxEntityInteractive(), true);
  const savedXbox = CFG.roles.xbox;
  CFG.roles.xbox = "";
  assert.equal(t.xboxEntityInteractive(), false);
  await t.refreshXboxAppCatalog();
  CFG.roles.xbox = savedXbox;
  const live = window.WebSocket.instances.at(-1);
  const prevState = live.readyState;
  live.readyState = window.WebSocket.CLOSED;
  await t.refreshXboxAppCatalog();
  live.readyState = prevState;
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "unavailable", a: {} } } });
  await t.refreshXboxAppCatalog();
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "unknown", a: {} } } });
  assert.equal(t.xboxEntityInteractive(), false);
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "", a: {} } } });
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "on", a: {} } } });
  const catalog = await t.refreshXboxAppCatalog();
  assert.ok(Array.isArray(catalog.apps));
  const again = t.refreshXboxAppCatalog();
  await t.refreshXboxAppCatalog();
  await again;
  assert.ok(t.orderedXboxApps().length >= 0);
  t.setFavoriteApps([
    { productId: "APP1", label: "" },
    { productId: "APP1", label: "dup" },
    { productId: "", label: "skip" },
    { productId: "ZZ", label: "  " },
  ]);
  t.orderedXboxApps();
  assert.match(t.catalogHintText(), /synced|Loading|Wake/);
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "off", a: {} } } });
  t.catalogHintText();
  store.setItem("theater.xboxAppCatalog", JSON.stringify({ fetchedAt: 0, apps: [] }));
  t.catalogHintText();
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "on", a: {} } } });
  t.catalogHintText();

  document.getElementById("xbox-library-picker").classList.remove("hidden");
  document.getElementById("xbox-blacklist-picker").classList.remove("hidden");
  t.renderFavoritesSettings();
  t.renderLibraryPicker();
  t.renderBlacklistSettings();
  t.renderBlacklistPicker();
  t.renderXboxAppsStrip();
  t.renderXboxAppsStrip();
  t.openXboxAppsSheet();
  await flush(8);
  t.closeXboxAppsSheet();
  const tile = document.querySelector("[data-xbox-app]");
  if (tile) {
    tile.disabled = true;
    doubleTap(window, tile);
    tile.disabled = false;
    doubleTap(window, tile);
  }
  t.launchXboxApp("");
  CFG.roles.xbox = "";
  t.launchXboxApp("APP1");
  CFG.roles.xbox = savedXbox;
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "off", a: { app_name: "old", media_title: "old" } } } });
  t.launchXboxApp("APP1");
  t.launchXboxApp("missing-app");
  await flush(4);

  const favBtn = document.querySelector("[data-fav-move='down']");
  if (favBtn) ptr(window, favBtn, "pointerdown");
  const upBtn = document.querySelector("[data-fav-move='up']");
  if (upBtn) ptr(window, upBtn, "pointerdown");
  const rm = document.querySelector("[data-fav-remove]");
  if (rm) ptr(window, rm, "pointerdown");
  t.setFavoriteApps([{ productId: "APP1", label: "N" }, { productId: "ZZ", label: "Z" }]);
  t.renderFavoritesSettings();
  const list = document.getElementById("xbox-favorites-list");
  list.innerHTML = "";
  t.moveFavorite("nope", "up");
  t.moveFavorite("APP1", "up");
  t.setFavoriteApps([{ productId: "APP1", label: "N" }, { productId: "ZZ", label: "Z" }]);
  t.renderFavoritesSettings();
  t.moveFavorite("APP1", "down");
  t.moveFavorite("APP1", "down");
  await new Promise((r) => setTimeout(r, 40));
  list.querySelectorAll(".fav-swap").forEach((el) => {
    const child = document.createElement("span");
    el.appendChild(child);
    child.dispatchEvent(Object.assign(new window.Event("transitionend", { bubbles: true }), { propertyName: "transform" }));
    el.dispatchEvent(Object.assign(new window.Event("transitionend"), { propertyName: "opacity" }));
    el.dispatchEvent(Object.assign(new window.Event("transitionend"), { propertyName: "transform" }));
  });
  const orphan = document.createElement("div");
  const orphan2 = document.createElement("div");
  await t.animateFavoriteSwap(orphan, orphan2);
  t.syncFavoriteMoveButtons(list);
  document.querySelectorAll("[data-bl-id]").forEach((btn) => doubleTap(window, btn));
  document.querySelectorAll("[data-lib-id]").forEach((btn) => {
    btn.disabled = true;
    doubleTap(window, btn);
    btn.disabled = false;
    doubleTap(window, btn);
  });
  t.setBlacklistApps([]);
  t.renderBlacklistSettings();
  t.setXboxAppCatalog([]);
  t.renderBlacklistPicker();
  t.renderLibraryPicker();
  t.setFavoriteApps([]);
  t.renderFavoritesSettings();
  store.removeItem("theater.xboxAppCatalog");
  t.renderXboxAppsStrip();

  t.setAtvFavorites(null);
  t.setAtvFavorites([{ bundleId: "com.a", label: "" }, { bundleId: "" }, null]);
  store.setItem("theater.appletvFavoriteApps", "null");
  same(t.getAtvFavorites(), []);
  store.removeItem("theater.appletvAppBlacklist");
  assert.ok(t.getAtvBlacklist().length);
  store.setItem("theater.appletvAppBlacklist", "{");
  t.getAtvBlacklist();
  store.setItem("theater.appletvAppBlacklist", "{}");
  same(t.getAtvBlacklist(), []);
  t.setAtvBlacklist([{ bundleId: "com.apple.TVSettings", label: "Settings" }]);
  t.atvBlacklistedIds();
  store.setItem("theater.appletvAppCatalog", "null");
  t.getAtvCatalog();
  t.setAtvCatalog(null);
  t.setAtvCatalog([{ bundleId: "com.a", label: "A", thumbnail: "" }, { bundleId: "", label: "src", sourceName: "src" }]);
  t.flattenAtvApps(null, [], new Set());
  const atvOut = [];
  t.flattenAtvApps({
    media_content_type: "app",
    media_content_id: "apps",
    title: " ",
    children: [{ media_content_type: "app", media_content_id: "com.a", title: "A" }, { media_content_type: "movie", media_content_id: "x" }],
  }, atvOut, new Set());
  assert.equal(t.atvEntityInteractive(), true);
  const savedAtv = CFG.roles.appletv;
  CFG.roles.appletv = "";
  assert.equal(t.atvEntityInteractive(), false);
  assert.match(t.progressCopy("watch_streaming")[1], /projector|processor|receiver|Apple|activity|inputs|Waiting/);
  await t.refreshAtvCatalog();
  CFG.roles.appletv = savedAtv;
  t.applyEntityDiff({ a: { [CFG.roles.appletv]: { s: "unavailable", a: {} } } });
  await t.refreshAtvCatalog();
  t.applyEntityDiff({ a: { [CFG.roles.appletv]: { s: "on", a: { source_list: ["", "Netflix"] } } } });
  live.readyState = window.WebSocket.CLOSED;
  await t.refreshAtvCatalog();
  live.readyState = window.WebSocket.OPEN;
  await t.refreshAtvCatalog();
  const atvAgain = t.refreshAtvCatalog();
  await atvAgain;
  t.orderedAtvApps();
  t.setAtvFavorites([{ bundleId: "com.a", label: " " }, { bundleId: "com.a", label: "dup" }, { bundleId: "com.apple.TVSettings", label: "Settings" }]);
  t.orderedAtvApps();
  t.atvCatalogHint();
  t.applyEntityDiff({ a: { [CFG.roles.appletv]: { s: "off", a: {} } } });
  t.atvCatalogHint();
  store.setItem("theater.appletvAppCatalog", JSON.stringify({ fetchedAt: 0, apps: [] }));
  t.atvCatalogHint();
  document.getElementById("appletv-library-picker").classList.remove("hidden");
  document.getElementById("appletv-blacklist-picker").classList.remove("hidden");
  t.renderAtvFavoritesSettings();
  t.renderAtvBlacklistSettings();
  t.renderAtvLibraryPicker();
  t.renderAtvBlacklistPicker();
  t.renderAtvAppsStrip();
  t.renderAtvAppsStrip();
  t.openAtvAppsSheet();
  await flush(6);
  t.closeAtvAppsSheet();
  document.querySelectorAll("[data-atv-app]").forEach((btn) => {
    btn.disabled = true;
    doubleTap(window, btn);
    btn.disabled = false;
    doubleTap(window, btn);
  });
  t.launchAtvApp("");
  CFG.roles.appletv = "";
  t.launchAtvApp("com.a");
  CFG.roles.appletv = savedAtv;
  t.launchAtvApp("com.a");
  t.launchAtvApp("missing");
  document.querySelectorAll("[data-atv-fav-move], [data-atv-fav-remove], [data-atv-bl-remove], [data-atv-lib-id], [data-atv-bl-id]").forEach((btn) => {
    ptr(window, btn, "pointerdown");
    doubleTap(window, btn);
  });
  t.setAtvFavorites([]);
  t.setAtvBlacklist([]);
  t.setAtvCatalog([]);
  t.renderAtvFavoritesSettings();
  t.renderAtvBlacklistSettings();
  t.renderAtvLibraryPicker();
  t.renderAtvBlacklistPicker();
  t.renderAtvAppsStrip();

  assert.equal(t.currentTheme(), document.documentElement.getAttribute("data-theme") || "ember");
  document.documentElement.setAttribute("data-theme", "nope");
  assert.equal(t.currentTheme(), "ember");
  storageProto.setItem = () => { throw new Error("theme"); };
  t.applyTheme("nope");
  t.applyTheme("void");
  storageProto.setItem = savedStorage.setItem;
  t.applyTheme("phosphor");
  assert.equal(t.fmtClock(-1), "");
  assert.equal(t.fmtClock(Number.NaN), "");
  assert.equal(t.fmtClock(65), "1:05");
  assert.equal(t.fmtClock(3661), "1:01:01");
  assert.equal(t.mediaClock(null), null);
  assert.equal(t.mediaClock({ attributes: { media_duration: 0 } }), null);
  assert.ok(t.mediaClock({ state: "paused", attributes: { media_duration: 10, media_position: -5 } }));
  assert.ok(t.mediaClock({
    state: "playing",
    attributes: { media_duration: 10, media_position: 3, media_position_updated_at: "not-a-date" },
  }));
  assert.ok(t.mediaClock({
    state: "playing",
    attributes: { media_duration: 10, media_position: 3, media_position_updated_at: new Date(Date.now() - 20000).toISOString() },
  }));
  assert.equal(t.artSrc(null), "");
  assert.equal(t.artSrc({ attributes: { entity_picture: "relative" } }), "");
  assert.match(t.artSrc({ attributes: { entity_picture_local: "/api/x" } }), /media-art/);
  t.fillNowPlaying("missing", {});
  t.fillNowPlaying("xbox", { state: "paused", attributes: {} });
  t.fillNowPlaying("xbox", {
    state: "playing",
    attributes: { media_title: "Halo", media_content_type: "episode", media_series_title: "Halo", media_duration: 40, media_position: 4, entity_picture: "/api/x" },
  });
  t.fillNowPlaying("xbox", {
    state: "playing",
    attributes: { media_title: "Halo", media_content_type: "episode", media_artist: "Halo", entity_picture: "/api/x" },
  });
  t.fillNowPlaying("disc", { state: "idle", attributes: { media_content_type: "music", app_name: "Radio" } });
  ["game", "movie", "tvshow", "episode", "music", "channel", "video", "app"].forEach((kind) => {
    t.fillNowPlaying("appletv", { state: "playing", attributes: { media_title: kind, media_content_type: kind, media_channel: "C" } });
  });
  t.mediaTicking();
  const formats = ["", "Dolby Atmos", "TrueHD", "DTS:X", "DTS-HD MA", "Master Audio", "Digital Plus", "DD+", "Dolby Digital", "DD", "PCM", "Supercalifragilistic", "Stereo"];
  formats.forEach((format) => t.avrAudioShort(format));
  t.avrAudioFormat({});
  t.avrAudioFormat({ attributes: { audio_information: { format: "PCM" } } });
  t.avrAudioInfo({ attributes: { audio_information: "nope" } });
  const avrStates = [
    { state: "on", attributes: { audio_information: { input_signal_format: "TrueHD" }, source: "GAME", sound_mode: "DIRECT" } },
    { state: "on", attributes: { source: "GAME", sound_mode: "Dolby Atmos" } },
    { state: "on", attributes: { source: "TV", sound_mode: "A very long listening mode name" } },
    { state: "on", attributes: { source: "TV", sound_mode: "THX/Cinema" } },
    { state: "off", attributes: { source: "GAME", sound_mode: "" } },
    { state: "", attributes: {} },
  ];
  avrStates.forEach((avr) => t.avrModeLabel(avr));
  assert.equal(t.avrModeLabel({ state: "on", attributes: { source: "GAME", sound_mode: "DIRECT" } }), "GAME");
  assert.equal(t.avrModeLabel({ state: "on", attributes: { source: "TV", sound_mode: "DIRECT" } }), "on");
  assert.equal(t.avrModeLabel({ state: "on", attributes: { source: "GAME", sound_mode: "Dolby Atmos" } }), "GAME \u00b7 Atmos");
  assert.equal(t.esc(null), "");
  assert.equal(t.esc("a<b>&\"c"), "a&lt;b&gt;&amp;&quot;c");
  ["", "unknown", "unavailable", "none", "frame_adapt_hdr", "hdr10", "hdr10+", "hlg", "sdr", "sdr1", "sdr2", "hdr1", "hdr2", "filmmaker", "cinema", "natural", "hdmi1", "hdmi2", "bt2020", "bt2020(constant_luminance)", "bt2020(non-constant_luminance)", "bt709", "no_data", "some_value"].forEach((value) => t.pretty(value));
  assert.equal(t.entityReady(null), false);
  assert.equal(t.entityReady({ state: "unknown" }), false);
  assert.equal(t.entityReady({ state: "on" }), true);
  t.factRow("Power", "", true);
  t.factRow("Power", null, false);
  t.factsBox([t.factRow("A", "B")]);
  t.chip("Cinema", true, "data-x='1'");
  t.chip("Natural", false, "");
  t.st("missing");

  const sample = { state: "On", attributes: { source: "GAME", picture: "cinema" } };
  assert.equal(t.specOk(null, {}), true);
  assert.equal(t.specOk(sample, { state: "On" }), true);
  assert.equal(t.specOk(sample, { state: "off" }), false);
  assert.equal(t.specOk(sample, { state_in: ["On", "off"] }), true);
  assert.equal(t.specOk(sample, { state_in: ["off"] }), false);
  assert.equal(t.specOk(sample, { not_state: ["on"] }), false);
  assert.equal(t.specOk(sample, { not_state: ["off"] }), true);
  assert.equal(t.specOk(sample, { attr: { picture: "cinema", missing: 1 } }), false);
  assert.equal(t.specOk(sample, { attr: { picture: "cinema" } }), true);
  assert.equal(t.specOk(sample, { source_contains: "GAME" }), true);
  assert.equal(t.specOk({ state: "x" }, { source_contains: "GAME" }), false);

  t.applyEntityDiff({ a: { [CFG.helpers.activity]: { s: "Nope" } } });
  assert.equal(t.contractFor(), null);
  same(t.unmet("required"), []);
  t.applyEntityDiff({ a: { [CFG.helpers.activity]: { s: "Watch Blu-Ray" } } });
  t.contractFor();
  t.unmet("required");
  t.unmet("warn");
  t.unmet("missing");
  t.applyEntityDiff({
    a: {
      [CFG.roles.display]: { s: "on" },
      [CFG.roles.processor]: { s: "on" },
      [CFG.roles.processorInput]: { s: "Blu-ray (3)" },
      [CFG.roles.processorMemory]: { s: "MEMA" },
      [CFG.roles.avr]: { s: "on", a: { source: "VIDEO3 ··· GAME/TV ··· GAME", volume_level: 0.4, is_volume_muted: false, sound_mode_list: ["DIRECT", "THX"], sound_mode: "DIRECT", audio_information: { input_signal_format: "PCM", input_frequency: "48 kHz", output_channels: "7.1", listening_mode: "Direct" } } },
      [CFG.roles.bluray]: { s: "playing" },
    },
  });
  t.unmet("required");
  assert.equal(t.isSettling(), false);
  assert.equal(t.isStarting(), false);
  t.applyEntityDiff({ a: { [CFG.roles.display]: { s: "off" } } });
  t.startScript("watch_bluray");
  assert.equal(t.isStarting(), true);
  t.startingKey();
  t.displayedActivity();
  t.applyEntityDiff({ a: { [CFG.helpers.error]: { s: "boom" } } });
  assert.equal(t.isSettling(), false);
  t.applyEntityDiff({ a: { [CFG.helpers.error]: { s: "" } } });
  ["shutdown", "resync", "play_xbox", "watch_bluray", "watch_streaming", "other"].forEach((key) => t.progressCopy(key));
  t.applyEntityDiff({ a: { [CFG.roles.display]: { s: "cooling" } } });
  t.progressCopy("shutdown");
  t.applyEntityDiff({ a: { [CFG.roles.display]: { s: "warming" }, [CFG.roles.processor]: { s: "off" } } });
  t.progressCopy("watch_bluray");
  t.applyEntityDiff({ a: { [CFG.roles.processor]: { s: "on" }, [CFG.roles.avr]: { s: "off" } } });
  t.progressCopy("watch_bluray");
  t.applyEntityDiff({ a: { [CFG.roles.avr]: { s: "on", a: { source: "GAME" } }, [CFG.roles.xbox]: { s: "off" }, [CFG.roles.bluray]: { s: "off" }, [CFG.roles.appletv]: { s: "off" } } });
  t.progressCopy("play_xbox");
  t.progressCopy("watch_bluray");
  t.progressCopy("watch_streaming");
  t.applyEntityDiff({ a: { [CFG.roles.display]: { s: "warming" }, [CFG.roles.xbox]: { s: "on" }, [CFG.roles.bluray]: { s: "on" }, [CFG.roles.appletv]: { s: "playing" } } });
  t.progressCopy("watch_bluray");
  t.applyEntityDiff({
    a: {
      [CFG.roles.display]: { s: "on" },
      [CFG.roles.processor]: { s: "on" },
      [CFG.roles.processorInput]: { s: "Blu-ray (3)" },
      [CFG.roles.processorMemory]: { s: "MEMA" },
      [CFG.roles.bluray]: { s: "on" },
    },
  });
  t.progressCopy("watch_bluray");
  t.render();
  document.getElementById("main").classList.add("hidden");
  t.render();
  document.getElementById("main").classList.remove("hidden");

  t.applyEntityDiff({ a: { [CFG.scripts.watch_bluray]: { s: "on" }, [CFG.scripts.play_xbox]: { s: "off" } } });
  assert.equal(t.runningScriptKey(), "watch_bluray");
  t.displayedActivity();
  t.applyEntityDiff({ a: { [CFG.scripts.watch_bluray]: { s: "off" }, [CFG.scripts.watch_streaming]: { s: "on" } } });
  t.displayedActivity();
  t.applyEntityDiff({ a: { [CFG.scripts.watch_streaming]: { s: "off" }, [CFG.scripts.play_xbox]: { s: "on" } } });
  t.displayedActivity();
  t.applyEntityDiff({ a: { [CFG.scripts.play_xbox]: { s: "off" }, [CFG.scripts.shutdown]: { s: "on" } } });
  t.contractFor();
  t.displayedActivity();
  t.progressCopy("shutdown");
  t.applyEntityDiff({ a: { [CFG.scripts.shutdown]: { s: "off" }, [CFG.scripts.resync]: { s: "on" } } });
  t.applyEntityDiff({ a: { [CFG.helpers.activity]: { s: "Idle" } } });
  t.displayedActivity();
  t.applyEntityDiff({ a: { [CFG.helpers.activity]: { s: "Watch Streaming" } } });
  t.displayedActivity();
  t.applyEntityDiff({ a: { [CFG.scripts.resync]: { s: "off" } } });

  ["jvc", "lumagen", "onkyo", "panasonic", "xbox", "appletv", "nope"].forEach((id) => {
    t.openSheet(id);
    t.renderSheet(false);
    t.renderSheet(true);
    t.sheetSignature();
  });
  t.applyEntityDiff({ a: { [CFG.roles.displayHours]: { s: "nope" }, [CFG.roles.displayPictureMode]: { s: "unknown", a: {} } } });
  t.openSheet("jvc");
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.processor]: { s: "off" }, [CFG.roles.processorInput]: { s: "Xbox (1)" } } });
  t.openSheet("lumagen");
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.processor]: { s: "on" }, [CFG.roles.processorVideo]: { s: "unknown" } } });
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.avr]: { s: "off", a: { volume_level: "x", source: "TV", is_volume_muted: false } } } });
  t.openSheet("onkyo");
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.avr]: { s: "on", a: { source: "GAME", volume_level: 0.2, is_volume_muted: true, sound_mode_list: [], sound_mode: "" } } } });
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.bluray]: { s: "unavailable" } } });
  t.openSheet("panasonic");
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.bluray]: { s: "" } } });
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.appletv]: { s: "on", a: { source: "Netflix" } } } });
  t.openSheet("appletv");
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "off" } } });
  t.openSheet("xbox");
  t.renderSheet(true);
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "on" } } });
  t.renderSheet(true);
  document.querySelectorAll("#device-body button").forEach((btn) => {
    btn.disabled = true;
    t.handleSheetButton(btn);
    btn.disabled = false;
    t.handleSheetButton(btn);
  });
  const mk = (attrs) => {
    const btn = document.createElement("button");
    Object.entries(attrs).forEach(([k, v]) => btn.setAttribute(k, v));
    return btn;
  };
  t.handleSheetButton(mk({ "data-select": "displayPictureMode", "data-option": "cinema" }));
  t.handleSheetButton(mk({ "data-sound": "DIRECT" }));
  t.handleSheetButton(mk({ "data-osd": "up" }));
  t.handleSheetButton(mk({ "data-sheet": "lumagenRestart" }));
  assert.ok(t.helpUntil > Date.now());
  t.handleSheetButton(mk({ "data-sheet": "lumagenReload" }));
  t.handleSheetButton(mk({ "data-sheet": "openSettings" }));
  t.handleSheetButton(mk({ "data-disc": "PLAY" }));
  t.handleSheetButton(mk({ "data-xbox": "A" }));
  t.closeSheet();
  t.openSheet(null);

  const wraps = [...document.querySelectorAll(".abxy-wrap, .disc-nav")];
  wraps.forEach((wrap) => {
    Object.defineProperty(wrap, "clientHeight", { configurable: true, get() { return 40; } });
    wrap.style.paddingTop = "4px";
    wrap.style.paddingBottom = "4px";
  });
  t.scalePadStacks();
  wraps.forEach((wrap) => {
    Object.defineProperty(wrap, "clientHeight", { configurable: true, get() { return 400; } });
  });
  t.scalePadStacks();
  t.scalePadStacks();
  const hiddenWrap = document.createElement("div");
  hiddenWrap.className = "abxy-wrap hidden";
  hiddenWrap.innerHTML = "<div class='pad-stack'></div>";
  document.body.appendChild(hiddenWrap);
  const emptyWrap = document.createElement("div");
  emptyWrap.className = "abxy-wrap";
  document.body.appendChild(emptyWrap);
  const tiny = document.createElement("div");
  tiny.className = "abxy-wrap";
  tiny.innerHTML = "<div class='pad-stack'></div>";
  Object.defineProperty(tiny, "clientHeight", { get() { return 4; } });
  const stack = tiny.querySelector(".pad-stack");
  Object.defineProperty(stack, "offsetHeight", { get() { return 4; } });
  document.body.appendChild(tiny);
  t.scalePadStacks();
  const rafs = [];
  window.requestAnimationFrame = (fn) => {
    rafs.push(fn);
    return rafs.length;
  };
  t.schedulePadScale();
  t.schedulePadScale();
  rafs.splice(0).forEach((fn) => fn());

  t.clearReconnectTimer();
  t.clearReconnectTimer();
  const keep = window.WebSocket.instances.at(-1);
  keep.readyState = window.WebSocket.OPEN;
  t.scheduleReconnect();
  keep.readyState = window.WebSocket.CONNECTING;
  t.scheduleReconnect();
  keep.readyState = window.WebSocket.CLOSED;
  t.scheduleReconnect();
  t.scheduleReconnect();
  await new Promise((r) => setTimeout(r, 30));
  t.ensureConnected();
  keep.readyState = window.WebSocket.OPEN;
  t.ensureConnected();
  t.onWake();
  document.dispatchEvent(new window.Event("visibilitychange"));
  Object.defineProperty(document, "visibilityState", { configurable: true, get() { return "hidden"; } });
  t.onVisibility();
  Object.defineProperty(document, "visibilityState", { configurable: true, get() { return "visible"; } });
  t.onVisibility();
  t.onVisibility();
  t.onPageShow({ persisted: true });
  t.onPageShow({ persisted: false });
  t.onPageShow(null);
  keep.close = () => { throw new Error("close"); };
  t.connectWs();
  await flush(6);
  t.showMain();
  document.getElementById("ha-url").value = "http://homeassistant.local/";
  document.getElementById("ha-token").value = "tok";
  const realTimeout = window.setTimeout;
  window.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms === 8000 ? 0 : ms, ...args);
  t.saveSetup();
  await flush(8);
  const probes = window.WebSocket.instances;
  const bad = probes[probes.length - 1];
  if (bad && bad.listeners) {
    bad.listeners.message.forEach((fn) => fn({ data: JSON.stringify({ type: "auth_invalid" }) }));
    bad.listeners.error.forEach((fn) => fn());
  }
  t.saveSetup();
  await flush(4);
  window.setTimeout = realTimeout;

  const volume = document.getElementById("volume");
  volume.value = "12";
  volume.dispatchEvent(new window.Event("input"));
  volume.dispatchEvent(new window.Event("change"));
  await flush(4);
  t.render();
  ptr(window, document.getElementById("mute"), "pointerdown");
  t.applyEntityDiff({ a: { [CFG.roles.avr]: { s: "on", a: { is_volume_muted: false, volume_level: null } } } });
  ptr(window, document.getElementById("mute"), "pointerdown");
  ptr(window, document.getElementById("vol-up"), "pointerdown");
  ptr(window, document.getElementById("vol-down"), "pointerdown");
  t.nudgeVolume("volume_up");
  const settingsVol = document.getElementById("settings-default-volume");
  settingsVol.value = "18";
  settingsVol.dispatchEvent(new window.Event("input"));
  ptr(window, document.getElementById("settings-clear-default-volume"), "pointerdown");
  t.syncSettingsVolumeUi();
  t.maybeApplyDefaultVolume(null);
  t.maybeApplyDefaultVolume({ state: "off" });
  t.maybeApplyDefaultVolume({ state: "on" });
  t.maybeApplyDefaultVolume({ state: "on" });
  volume.dispatchEvent(new window.Event("input"));
  t.maybeApplyDefaultVolume({ state: "on" });
  volume.dispatchEvent(new window.Event("change"));
  await flush(3);

  ptr(window, document.getElementById("open-settings"), "pointerdown");
  ptr(window, document.getElementById("idle-open-settings"), "pointerdown");
  document.getElementById("settings-title").dispatchEvent(new window.Event("click", { bubbles: true }));
  const settingsSheet = document.getElementById("settings-sheet");
  settingsSheet.dispatchEvent(new window.Event("click"));
  ptr(window, document.getElementById("settings-back"), "pointerdown");
  ptr(window, document.getElementById("open-xbox-apps"), "pointerdown");
  ptr(window, document.getElementById("xbox-apps-back"), "pointerdown");
  const xboxSheet = document.getElementById("xbox-apps-sheet");
  document.getElementById("xbox-apps-title").dispatchEvent(new window.Event("click", { bubbles: true }));
  xboxSheet.dispatchEvent(new window.Event("click"));
  ptr(window, document.getElementById("open-appletv-apps"), "pointerdown");
  ptr(window, document.getElementById("appletv-apps-back"), "pointerdown");
  const atvSheet = document.getElementById("appletv-apps-sheet");
  document.getElementById("appletv-apps-title").dispatchEvent(new window.Event("click", { bubbles: true }));
  atvSheet.dispatchEvent(new window.Event("click"));
  ptr(window, document.getElementById("xbox-favorites-add"), "pointerdown");
  ptr(window, document.getElementById("xbox-favorites-add"), "pointerdown");
  ptr(window, document.getElementById("xbox-blacklist-add"), "pointerdown");
  ptr(window, document.getElementById("xbox-blacklist-add"), "pointerdown");
  ptr(window, document.getElementById("appletv-favorites-add"), "pointerdown");
  ptr(window, document.getElementById("appletv-favorites-add"), "pointerdown");
  ptr(window, document.getElementById("appletv-blacklist-add"), "pointerdown");
  ptr(window, document.getElementById("appletv-blacklist-add"), "pointerdown");
  await flush(8);

  t.openShutdownConfirm();
  const confirm = document.getElementById("shutdown-confirm");
  document.getElementById("shutdown-ok").dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  confirm.dispatchEvent(new window.Event("pointerdown"));
  t.openShutdownConfirm();
  ptr(window, document.getElementById("shutdown-cancel"), "pointerdown");
  t.applyEntityDiff({
    a: {
      [CFG.roles.display]: { s: "off" },
      [CFG.roles.processor]: { s: "off" },
      [CFG.roles.avr]: { s: "off" },
      [CFG.roles.bluray]: { s: "off" },
      [CFG.roles.xbox]: { s: "off" },
      [CFG.roles.appletv]: { s: "off" },
      [CFG.helpers.error]: { s: "prior shutdown failure" },
    },
  });
  t.startScript("shutdown");
  assert.equal(t.states[CFG.helpers.error].state, "prior shutdown failure");
  t.applyEntityDiff({ a: { [CFG.roles.processor]: { s: "unavailable" } } });
  t.startScript("shutdown");
  t.startKey = null;
  t.applyEntityDiff({ a: { [CFG.roles.processor]: { s: "off" }, [CFG.roles.xbox]: { s: "on" } } });
  t.startScript("shutdown");
  t.startKey = null;
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "off" }, [CFG.scripts.watch_bluray]: { s: "on" } } });
  t.startScript("shutdown");
  t.startKey = null;
  t.applyEntityDiff({ a: { [CFG.scripts.watch_bluray]: { s: "off" }, [CFG.scripts.shutdown]: { s: "on" } } });
  t.startScript("shutdown");
  t.applyEntityDiff({ a: { [CFG.scripts.shutdown]: { s: "off" }, [CFG.roles.display]: { s: "on" } } });
  t.startScript("shutdown");
  t.startScript("watch_streaming");
  t.startScript("resync");
  live.readyState = window.WebSocket.CLOSED;
  t.startScript("play_xbox");
  await flush(4);

  ptr(window, document.getElementById("help"), "pointerdown");
  document.querySelectorAll("[data-script]").forEach((btn) => ptr(window, btn, "pointerdown"));
  ptr(window, document.getElementById("shutdown-ok"), "pointerdown");
  document.querySelectorAll("[data-disc], [data-xbox], [data-appletv], [data-look]").forEach((btn) => ptr(window, btn, "pointerdown"));
  const savedRemote = CFG.roles.appletvRemote;
  CFG.roles.appletvRemote = "";
  document.querySelectorAll("[data-appletv]").forEach((btn) => ptr(window, btn, "pointerdown"));
  CFG.roles.appletvRemote = savedRemote;
  ["xbox-art", "disc-art", "appletv-art"].forEach((id) => {
    document.getElementById(id).dispatchEvent(new window.Event("error"));
  });
  const form = document.querySelector(".xbox-type");
  const input = form.querySelector("input");
  input.value = " ";
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  input.value = "Hello";
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  document.body.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  const status = document.getElementById("status");
  status.dispatchEvent(Object.assign(new window.Event("pointerdown", { bubbles: true }), { pointerType: "touch", button: 0 }));
  t.render();
  const pill = status.querySelector("[data-device]");
  if (pill) {
    pill.dispatchEvent(Object.assign(new window.Event("pointerdown", { bubbles: true }), { pointerType: "mouse", button: 2 }));
    pill.dispatchEvent(Object.assign(new window.Event("pointerdown", { bubbles: true }), { pointerType: "touch", button: 0 }));
    pill.dispatchEvent(new window.Event("click", { bubbles: true }));
    pill._pressSent = false;
    pill.dispatchEvent(new window.Event("click", { bubbles: true }));
  }
  ptr(window, document.getElementById("device-back"), "pointerdown");
  ptr(window, document.getElementById("reconnect"), "pointerdown");
  window.dispatchEvent(new window.Event("resize"));
  window.dispatchEvent(new window.Event("orientationchange"));
  window.dispatchEvent(new window.Event("focus"));
  window.dispatchEvent(new window.Event("online"));
  document.dispatchEvent(new window.Event("resume"));
  window.dispatchEvent(Object.assign(new window.Event("pageshow"), { persisted: true }));
  window.dispatchEvent(Object.assign(new window.Event("pageshow"), { persisted: false }));
  t.maybeRefreshXboxCatalog();
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "playing" } } });
  t.maybeRefreshXboxCatalog();
  t.maybeRefreshXboxCatalog();
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "unavailable" } } });
  t.maybeRefreshXboxCatalog();
  t.applyEntityDiff({ a: { [CFG.roles.appletv]: { s: "playing" } } });
  t.maybeRefreshAtvCatalog();
  t.maybeRefreshAtvCatalog();
  CFG.roles.appletv = "";
  t.maybeRefreshAtvCatalog();
  t.mediaTicking();
  CFG.roles.appletv = savedAtv;
  await flush(8);
  await new Promise((r) => setTimeout(r, 450));
  document.getElementById("main").classList.add("hidden");
  await new Promise((r) => setTimeout(r, 450));
  window.TheaterApp.stop();
  t.connectWs();
  t.scheduleReconnect();
  t.ensureConnected();
  t.onWake();
  window.TheaterApp.stop();
});

test("standalone, missing controls, and failed sockets still boot", async () => {
  const modes = [
    { standalone: true, matchMedia: undefined },
    { matchMedia: null },
    { matchMedia: matchOnly("standalone") },
    { matchMedia: matchOnly("fullscreen") },
    { matchMedia: matchOnly("minimal-ui") },
    { matchMedia: matchOnly(""), noVisualViewport: true, noResizeObserver: true },
  ];
  for (const options of modes) {
    const ctx = await boot(options);
    ctx.window.TheaterApp.stop();
  }

  const bare = await boot({
    skipControls: true,
    beforeApp(window) {
      window.TheaterControls = {};
    },
  });
  bare.window.__theater.renderXboxAppsStrip();
  bare.window.__theater.renderAtvAppsStrip();
  bare.window.__theater.openSettings();
  const activity = bare.document.querySelector("[data-script='play_xbox']");
  activity.disabled = true;
  activity.dispatchEvent(new bare.window.Event("click", { bubbles: true }));
  const look = bare.document.querySelector("[data-look]");
  look.dispatchEvent(new bare.window.Event("click", { bubbles: true }));
  bare.window.TheaterApp.stop();

  const missing = await boot({
    stripIds: [
      "settings-sheet", "open-settings", "idle-open-settings", "settings-back",
      "xbox-apps-sheet", "open-xbox-apps", "xbox-apps-back",
      "appletv-apps-sheet", "open-appletv-apps", "appletv-apps-back",
      "settings-default-volume", "settings-clear-default-volume",
      "xbox-favorites-add", "xbox-blacklist-add",
      "appletv-favorites-add", "appletv-blacklist-add",
      "appletv-deck", "appletv-state", "idle-deck",
      "settings-cache", "notice", "help", "activities", "boot",
    ],
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes("auth.json")) return { ok: false, json: async () => { throw new Error("auth"); } };
      if (href.includes("contracts")) throw new Error("contracts");
      throw new Error("fetch");
    },
  });
  const mt = missing.window.__theater;
  mt.openSettings();
  mt.closeSettings();
  mt.openXboxAppsSheet();
  mt.closeXboxAppsSheet();
  mt.openAtvAppsSheet();
  mt.closeAtvAppsSheet();
  mt.syncSettingsVolumeUi();
  mt.finishBoot();
  missing.window.TheaterApp.stop();

  const custom = await boot({
    mutateConfig(cfg) {
      cfg.roles.customRole = "sensor.custom_role";
      cfg.activities.push({ id: "custom_act", label: "Custom", script: "script.custom_act", icon: "other", deck: "transport" });
      cfg.scripts.custom_act = "script.custom_act";
    },
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes("auth.json")) {
        return { ok: true, json: async () => ({ haUrl: "https://ha.example/", token: "tok" }) };
      }
      if (href.includes("contracts")) {
        return {
          ok: true,
          json: async () => ({
            "Watch Blu-Ray": { required: [{ role: "customRole", state: "on" }, { role: "unconfiguredRole", state: "on" }] },
            Idle: { required: [] },
          }),
        };
      }
      if (href.includes("onkyo-osd")) return { ok: false, json: async () => ({}) };
      return { ok: false };
    },
    wsHooks: {
      onSend(msg) {
        if (msg.type === "auth") return { type: "auth_invalid" };
        if (msg.type === "get_states") return { id: msg.id, type: "result", success: true, result: null };
        if (msg.type === "call_service" && msg.domain === "script") {
          return { id: msg.id, type: "result", success: false, error: { message: "nope" } };
        }
        if (msg.type === "call_service") {
          return { id: msg.id, type: "result", success: false, error: {} };
        }
        if (msg.type === "media_player/browse_media" && !msg.media_content_id) {
          return { id: msg.id, type: "result", success: false, error: { message: "browse" } };
        }
        return null;
      },
    },
  });
  const ct = custom.window.__theater;
  ct.applyEntityDiff({
    a: {
      [custom.window.THEATER_CONFIG.roles.display]: { s: "on" },
      [custom.window.THEATER_CONFIG.roles.processor]: { s: "on" },
      [custom.window.THEATER_CONFIG.roles.avr]: { s: "on", a: { source: "GAME" } },
      [custom.window.THEATER_CONFIG.roles.bluray]: { s: "on" },
      [custom.window.THEATER_CONFIG.roles.xbox]: { s: "on" },
      [custom.window.THEATER_CONFIG.helpers.activity]: { s: "Watch Blu-Ray" },
    },
  });
  ct.progressCopy("watch_bluray");
  ct.progressCopy("other");
  const btn = custom.document.createElement("button");
  btn.dataset.osd = "enter";
  ct.handleSheetButton(btn);
  custom.window.fetch = async () => { throw new Error("osd"); };
  ct.handleSheetButton(btn);
  ct.applyEntityDiff({ a: { [custom.window.THEATER_CONFIG.roles.xbox]: { s: "on" } } });
  await ct.refreshXboxAppCatalog();
  await ct.refreshAtvCatalog();
  await flush(6);
  custom.window.TheaterApp.stop();
});

test("remaining offline branches", async (hook) => {
  let ctx;
  hook.after(() => {
    if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
  });
  ctx = await boot();
  const { window } = ctx;
  const { document } = window;
  const t = window.__theater;
  const CFG = window.THEATER_CONFIG;
  const ids = Object.values(CFG.roles).concat(Object.values(CFG.helpers), Object.values(CFG.scripts));
  t.applyEntityDiff({ r: ids });
  t.progressCopy("watch_bluray");
  t.progressCopy("shutdown");
  t.mediaTicking();
  t.currentActivity();
  t.pillDetail({});
  t.pill("jvc", "JVC", "", "", false);
  t.pill("jvc", "JVC", "warming", "warm", true);
  assert.match(t.pill("jvc", "JVC", "cooling", "cooling", false), /dot warn/);
  assert.match(t.pill("lumagen", "Lumagen", "off", "off", false), /dot off/);
  assert.match(t.pill("lumagen", "Lumagen", "unknown", "unknown", false), /dot warn/);
  assert.match(t.pill("lumagen", "Lumagen", "unavailable", "unavailable", false), /dot warn/);
  assert.match(t.pill("lumagen", "Lumagen", "on", "Blu-ray", false), /dot on/);
  for (const id of ["jvc", "lumagen", "onkyo", "panasonic", "appletv", "xbox"]) {
    t.openSheet(id);
    t.renderSheet(true);
  }
  t.sheetSignature();
  document.getElementById("main").classList.remove("hidden");
  t.render();
  t.render();
  const playing = {
    state: "playing",
    attributes: {
      media_duration: 40,
      media_position: 1,
      media_position_updated_at: new Date(Date.now() - 1000).toISOString(),
    },
  };
  t.states[CFG.roles.xbox] = playing;
  t.states[CFG.roles.bluray] = playing;
  t.states[CFG.roles.appletv] = playing;
  t.tickClocks();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.match(document.getElementById("xbox-sub").textContent, /\d+:\d+/);
  delete t.states[CFG.roles.xbox];
  delete t.states[CFG.roles.bluray];
  delete t.states[CFG.roles.appletv];
  t.tickClocks();
  CFG.roles.appletv = "";
  CFG.roles.xbox = "";
  t.tickClocks();
  t.progressCopy("play_xbox");
  t.mediaTicking();
  t.render();
  t.maybeRefreshXboxCatalog();
  t.maybeRefreshAtvCatalog();
  CFG.roles.appletv = "media_player.apple_tv";
  CFG.roles.xbox = "media_player.xbox";

  const sock = window.WebSocket.instances.at(-1);
  sock.readyState = window.WebSocket.CLOSED;
  t.launchXboxApp("APP1");
  t.launchAtvApp("com.a");
  t.handleSheetButton(Object.assign(document.createElement("button"), {}));
  const mk = (attrs) => {
    const btn = document.createElement("button");
    Object.entries(attrs).forEach(([k, v]) => btn.setAttribute(k, v));
    return btn;
  };
  for (const btn of [
    mk({ "data-select": "displayPictureMode", "data-option": "cinema" }),
    mk({ "data-sound": "DIRECT" }),
    mk({ "data-osd": "up" }),
    mk({ "data-sheet": "lumagenRestart" }),
    mk({ "data-sheet": "lumagenReload" }),
    mk({ "data-disc": "PLAY" }),
    mk({ "data-xbox": "A" }),
  ]) t.handleSheetButton(btn);
  window.fetch = async () => ({ ok: false });
  t.handleSheetButton(mk({ "data-osd": "down" }));
  t.applyEntityDiff({ a: { [CFG.roles.processor]: { s: "on" } } });
  t.render();
  ptr(window, document.getElementById("help"), "pointerdown");
  document.querySelectorAll("[data-disc], [data-xbox], [data-appletv]").forEach((btn) => ptr(window, btn, "pointerdown"));
  const form = document.querySelector("#device-body .xbox-type, .xbox-type");
  const input = form.querySelector("input");
  input.value = "Hello";
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await flush(4);
  t.startScript("watch_streaming");
  sock.readyState = window.WebSocket.OPEN;
  t.connectWs();
  await flush(4);

  const realNow = Date.now;
  t.applyEntityDiff({
    a: {
      [CFG.helpers.activity]: { s: "Watch Blu-Ray" },
      [CFG.roles.display]: { s: "off" },
      [CFG.helpers.error]: { s: "" },
    },
  });
  t.startScript("watch_bluray");
  t.render();
  Date.now = () => realNow() + 4000;
  t.render();
  Date.now = () => realNow() + 200000;
  t.render();
  Date.now = realNow;

  const wrap = document.createElement("div");
  wrap.className = "abxy-wrap";
  wrap.innerHTML = "<div class='pad-stack'></div>";
  document.getElementById("main").appendChild(wrap);
  const stack = wrap.querySelector(".pad-stack");
  Object.defineProperty(wrap, "clientHeight", { configurable: true, get() { return wrap._h || 80; } });
  Object.defineProperty(stack, "offsetHeight", { configurable: true, get() { return stack._h || 200; } });
  t.scalePadStacks();
  t.scalePadStacks();
  stack.style.zoom = "0.5";
  stack.dataset.padNatural = "200";
  wrap._h = 80;
  t.scalePadStacks();
  wrap._h = 400;
  stack._h = 100;
  stack.style.zoom = "";
  t.scalePadStacks();

  const rowB = document.createElement("li");
  const rowA = document.createElement("li");
  const parent = document.createElement("ul");
  parent.append(rowB, rowA);
  document.body.appendChild(parent);
  let n = 0;
  const box = (first, second) => () => {
    const top = n < 2 ? first : second;
    n += 1;
    return { top, left: 0, width: 8, height: 8, right: 8, bottom: top + 8 };
  };
  rowA.getBoundingClientRect = box(0, 40);
  rowB.getBoundingClientRect = box(40, 0);
  window.requestAnimationFrame = (fn) => {
    fn();
    return 1;
  };
  const swapping = t.animateFavoriteSwap(rowA, rowB);
  rowA.dispatchEvent(Object.assign(new window.Event("transitionend"), { propertyName: "transform" }));
  rowB.dispatchEvent(Object.assign(new window.Event("transitionend"), { propertyName: "transform" }));
  await swapping;
  parent.insertBefore(rowA, rowB);
  n = 0;
  await t.animateFavoriteSwap(rowA, rowB);

  t.setFavoriteApps([{ productId: "A", label: "A" }, { productId: "B", label: "" }]);
  t.setXboxAppCatalog([
    { productId: "A", label: "A", thumbnail: "/api/a", media_content_type: "app" },
    { productId: "B", thumbnail: "/b", media_content_type: "app" },
    { productId: "C", label: "C", thumbnail: "/c", media_content_type: "app" },
  ]);
  document.getElementById("xbox-favorites-list").innerHTML = "";
  t.moveFavorite("A", "down");
  t.setAtvFavorites([{ bundleId: "com.a", label: "" }, { bundleId: "com.b", label: "B" }]);
  t.setAtvCatalog([
    { bundleId: "com.a", label: "", thumbnail: "" },
    { bundleId: "com.b", label: "B", thumbnail: "/app-icon?id=com.b" },
  ]);
  t.setAtvBlacklist([]);
  ["xbox-library-picker", "xbox-blacklist-picker", "appletv-library-picker", "appletv-blacklist-picker"].forEach((id) => {
    document.getElementById(id).classList.remove("hidden");
  });
  t.renderFavoritesSettings();
  t.renderBlacklistSettings();
  t.renderLibraryPicker();
  t.renderBlacklistPicker();
  t.renderAtvFavoritesSettings();
  t.renderAtvBlacklistSettings();
  t.renderAtvLibraryPicker();
  t.renderAtvBlacklistPicker();
  t.renderXboxAppsStrip();
  t.renderAtvAppsStrip();
  const tile = document.querySelector("[data-xbox-app]");
  if (tile) {
    tile.disabled = true;
    doubleTap(window, tile);
    tile.disabled = false;
    doubleTap(window, tile);
  }
  document.querySelectorAll("[data-bl-id], [data-lib-id], [data-atv-lib-id], [data-atv-bl-id]").forEach((btn) => {
    doubleTap(window, btn);
    doubleTap(window, btn);
  });
  window.localStorage.removeItem("theater.xboxAppCatalog");
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "off" } } });
  t.catalogHintText();
  t.applyEntityDiff({
    a: {
      [CFG.roles.appletv]: { s: "on", a: { source_list: ["", "Netflix"] } },
      [CFG.roles.bluray]: { s: "playing" },
    },
  });
  const openSock = window.WebSocket.instances.at(-1);
  openSock.readyState = window.WebSocket.OPEN;
  openSock.send = (raw) => {
    const msg = JSON.parse(raw);
    queueMicrotask(() => openSock._emit({
      id: msg.id,
      type: "result",
      success: true,
      result: { children: [{ title: "Other", media_content_id: "x" }] },
    }));
  };
  await t.refreshAtvCatalog();
  openSock.readyState = window.WebSocket.CLOSED;
  t.maybeApplyDefaultVolume({ state: "on" });
  t.render();
  document.querySelectorAll("[data-disc], [data-appletv]").forEach((btn) => ptr(window, btn, "pointerdown"));
  window.WebSocket.instances.forEach((inst) => { inst.readyState = window.WebSocket.CLOSED; });
  t.scheduleReconnect();
  t.clearReconnectTimer();
  window.WebSocket.instances.forEach((inst) => { inst.readyState = window.WebSocket.CLOSED; });
  t.ensureConnected();

  document.getElementById("reconnect").click();
  const status = document.getElementById("status");
  t.render();
  status.dispatchEvent(new window.Event("click", { bubbles: true }));
  const pill = status.querySelector("[data-device]") || document.createElement("button");
  if (!pill.isConnected) {
    pill.dataset.device = "jvc";
    status.appendChild(pill);
  }
  pill._pressSent = false;
  pill.dispatchEvent(new window.Event("click", { bubbles: true }));

  const Orig = window.WebSocket;
  window.WebSocket = class Probe {
    constructor() {
      this.listeners = { message: [], error: [], open: [], close: [] };
      this.readyState = 1;
    }
    addEventListener(type, fn) { (this.listeners[type] || []).push(fn); }
    send() {}
    close() {}
  };
  const origTimeout = window.setTimeout;
  window.setTimeout = (fn, ms, ...args) => (ms === 8000 ? fn() : origTimeout(fn, ms, ...args));
  t.saveSetup();
  window.WebSocket = class ProbeMessage extends Orig {
    constructor(url) {
      super(url);
      queueMicrotask(() => {
        this.listeners.message.forEach((fn) => fn({ data: JSON.stringify({ type: "auth_invalid" }) }));
        this.listeners.error.forEach((fn) => fn());
      });
    }
  };
  document.getElementById("ha-url").value = "http://homeassistant.local/";
  document.getElementById("ha-token").value = "tok";
  t.saveSetup();
  await flush(6);
  window.WebSocket = Orig;
  window.setTimeout = origTimeout;

  const live = window.WebSocket.instances.at(-1);
  live.readyState = window.WebSocket.CLOSED;
  t.scheduleReconnect();
  t.clearReconnectTimer();
  t.ensureConnected();
  await flush(4);
  t.handleMessage({ data: JSON.stringify({ id: 999, type: "result", success: false, error: {} }) });
  t.send({ type: "get_states" }).catch(() => {});
  await flush(2);
  t.handleMessage({ data: JSON.stringify({ id: window.WebSocket.instances.at(-1).sent.at(-1).id, type: "result", success: true, result: null }) });

  await new Promise((r) => setTimeout(r, 450));
});

test("taps, clock, and fallback boots", async (hook) => {
  let ctx;
  hook.after(() => {
    if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
  });
  ctx = await boot();
  const { window } = ctx;
  const { document } = window;
  const t = window.__theater;
  const CFG = window.THEATER_CONFIG;
  t.setXboxAppCatalog([
    { productId: "A", label: "A", thumbnail: "/api/a", media_content_type: "app" },
    { productId: "B", thumbnail: "/b", media_content_type: "app" },
  ]);
  t.setFavoriteApps([{ productId: "A", label: "A" }, { productId: "B", label: "B" }]);
  t.setBlacklistApps([{ productId: "A", label: "A" }]);
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "on", a: {} } } });
  ["xbox-blacklist-picker", "xbox-library-picker", "appletv-library-picker", "appletv-blacklist-picker"].forEach((id) => {
    document.getElementById(id).classList.remove("hidden");
  });
  t.renderBlacklistPicker();
  t.renderLibraryPicker();
  t.renderXboxAppsStrip();
  const tile = document.querySelector("[data-xbox-app]");
  tile.disabled = true;
  doubleTap(window, tile);
  tile.disabled = false;
  doubleTap(window, tile);
  t.renderBlacklistSettings();
  t.renderFavoritesSettings();
  document.querySelectorAll("[data-bl-remove], [data-fav-remove], [data-fav-move]").forEach((btn) => {
    ptr(window, btn, "pointerdown");
  });
  document.querySelectorAll("[data-bl-id], [data-lib-id], [data-bl-remove]").forEach((btn) => {
    doubleTap(window, btn);
    ptr(window, btn, "pointerdown");
    doubleTap(window, btn);
  });
  window.localStorage.removeItem("theater.xboxAppCatalog");
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "unavailable" } } });
  t.catalogHintText();
  window.localStorage.removeItem("theater.appletvAppCatalog");
  t.applyEntityDiff({ a: { [CFG.roles.appletv]: { s: "unknown" } } });
  t.atvCatalogHint();

  const realNow = window.Date.now.bind(window.Date);
  t.applyEntityDiff({
    a: {
      [CFG.helpers.activity]: { s: "Watch Blu-Ray" },
      [CFG.roles.display]: { s: "off" },
      [CFG.helpers.error]: { s: "" },
    },
  });
  document.getElementById("main").classList.remove("hidden");
  t.startScript("watch_bluray");
  window.Date.now = () => realNow() + 200000;
  t.render();
  window.Date.now = realNow;
  window.WebSocket.instances.forEach((inst) => { inst.readyState = window.WebSocket.CLOSED; });
  t.maybeApplyDefaultVolume({ state: "off" });
  t.maybeApplyDefaultVolume({ state: "on" });
  const storageProto = Object.getPrototypeOf(window.localStorage);
  const setItem = storageProto.setItem;
  storageProto.setItem = () => { throw new Error("full"); };
  t.setDefaultVolume(12);
  t.setAtvBlacklist(null);
  storageProto.setItem = setItem;
  t.handleMessage({ data: JSON.stringify({ id: 1, success: false }) });
  t.handleMessage({ data: JSON.stringify({ id: 1, success: false, error: { message: "nope" } }) });
  ctx.window.TheaterApp.stop();

  const bare = await boot({
    skipControls: true,
    beforeApp(view) {
      view.TheaterControls = {
        isIos() { return false; },
        bindImmediate(el, fn) {
          el.addEventListener("click", () => { if (!el.disabled) fn(); });
        },
      };
      view.localStorage.setItem("theater.xboxAppCatalog", JSON.stringify({
        fetchedAt: 1,
        apps: [
          { productId: "A", label: "A", thumbnail: "/a", media_content_type: "app" },
          { productId: "B", label: "", thumbnail: "/b", media_content_type: "app" },
        ],
      }));
      view.localStorage.setItem("theater.appletvAppCatalog", JSON.stringify({
        fetchedAt: 1,
        apps: [
          { bundleId: "com.a", label: "A" },
          { bundleId: "com.b", label: "B" },
        ],
      }));
      view.localStorage.setItem("theater.xboxFavoriteApps", JSON.stringify([{ productId: "A", label: "A" }]));
      view.localStorage.setItem("theater.appletvFavoriteApps", JSON.stringify([{ bundleId: "com.a", label: "A" }]));
    },
  });
  const bt = bare.window.__theater;
  ["xbox-blacklist-picker", "xbox-library-picker", "appletv-library-picker", "appletv-blacklist-picker"].forEach((id) => {
    bare.document.getElementById(id).classList.remove("hidden");
  });
  bt.renderLibraryPicker();
  bt.renderBlacklistPicker();
  bt.renderXboxAppsStrip();
  bt.renderAtvAppsStrip();
  bt.renderAtvLibraryPicker();
  bt.renderAtvBlacklistPicker();
  bare.document.querySelectorAll("[data-lib-id], [data-bl-id], [data-xbox-app], [data-atv-app], [data-atv-lib-id], [data-atv-bl-id]").forEach((btn) => {
    btn.disabled = true;
    btn.click();
    btn.disabled = false;
    btn.click();
    btn.click();
  });
  bare.window.TheaterApp.stop();

  t.flattenBrowseMedia({ can_play: true, media_content_id: "SPACE", title: "   " }, [], new Set());
  t.flattenAtvApps({ media_content_type: "app", media_content_id: "space", title: "   " }, [], new Set());
  t.launchXboxApp("missing-id");
  t.setFavoriteApps([]);
  t.setXboxAppCatalog([]);
  t.launchXboxApp("missing-id");
  t.launchAtvApp("missing.atv");
  t.applyEntityDiff({
    a: {
      [CFG.roles.xbox]: { s: "on", a: {} },
      [CFG.roles.appletv]: { s: "on", a: { source_list: ["Netflix"] } },
    },
  });
  const open = window.WebSocket.instances.at(-1);
  window.WebSocket.instances.forEach((sock) => {
    sock.readyState = window.WebSocket.OPEN;
    sock.sent = sock.sent || [];
    sock.send = (raw) => {
      const msg = JSON.parse(raw);
      sock.sent.push(msg);
      queueMicrotask(() => sock._emit({ id: msg.id, type: "result", success: true, result: null }));
    };
  });
  await t.refreshXboxAppCatalog();
  open.send = (raw) => {
    const msg = JSON.parse(raw);
    queueMicrotask(() => open._emit({
      id: msg.id,
      type: "result",
      success: false,
      error: {},
    }));
  };
  await t.refreshXboxAppCatalog();
  await t.refreshAtvCatalog();
  const pending = t.send({ type: "get_states" });
  const sentId = open.sent.at(-1).id;
  t.handleMessage({ data: JSON.stringify({ id: sentId, type: "result", success: true, result: null }) });
  t.handleMessage({ data: JSON.stringify({ id: sentId, type: "result", success: false, error: { message: "" } }) });
  t.handleMessage({ data: JSON.stringify({ id: sentId, type: "result", success: false }) });
  await pending.catch(() => {});
  document.querySelectorAll("[data-fav-remove], [data-bl-remove], [data-atv-fav-remove], [data-atv-bl-remove]").forEach((btn) => {
    const row = btn.closest("li");
    if (row) row.removeAttribute("data-product-id");
    if (row) row.removeAttribute("data-bundle-id");
    ptr(window, btn, "pointerdown");
  });
  t.moveFavorite("missing", "up");
  t.setFavoriteApps([{ productId: "ONLY", label: "Only" }]);
  t.renderFavoritesSettings();
  t.moveFavorite("ONLY", "up");
  t.moveFavorite("ONLY", "down");

  const timed = await boot({ timerUnref: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)" });
  const tsock = timed.window.WebSocket.instances.at(-1);
  tsock.readyState = timed.window.WebSocket.CLOSED;
  timed.window.__theater.scheduleReconnect();
  timed.window.__theater.render();
  timed.window.TheaterApp.stop();

  const thrown = await boot({
    fetchImpl: async () => { throw new Error("offline"); },
  });
  thrown.window.TheaterApp.stop();

  document.getElementById("main").classList.remove("hidden");
  t.startKey = null;
  t.helpUntil = 0;
  t.settleUntil = 0;
  t.noticeText = "";
  const waitTick = () => new Promise((resolve) => setTimeout(resolve, 450));
  t.applyEntityDiff({
    a: {
      [CFG.scripts.watch_bluray]: { s: "off" },
      [CFG.scripts.watch_streaming]: { s: "off" },
      [CFG.scripts.play_xbox]: { s: "off" },
      [CFG.scripts.shutdown]: { s: "off" },
      [CFG.scripts.resync]: { s: "off" },
      [CFG.roles.xbox]: {
        s: "playing",
        a: { media_duration: 30, media_position: 1, media_position_updated_at: new Date().toISOString() },
      },
    },
  });
  await waitTick();
  t.applyEntityDiff({ a: { [CFG.scripts.watch_streaming]: { s: "on" } } });
  await waitTick();
  t.applyEntityDiff({
    a: {
      [CFG.scripts.watch_streaming]: { s: "off" },
      [CFG.roles.processor]: { s: "on" },
    },
  });
  ptr(window, document.getElementById("help"), "pointerdown");
  await waitTick();
  t.helpUntil = 0;
  t.noticeText = "note";
  t.noticeUntil = Date.now() + 10000;
  await waitTick();
  t.noticeText = "";
  t.applyEntityDiff({ a: { [CFG.roles.xbox]: { s: "off", a: {} } } });
  ptr(window, document.getElementById("help"), "pointerdown");
  await waitTick();
  t.setAtvFavorites([]);
  t.setAtvCatalog([
    { bundleId: "com.b", label: "Beta" },
    { bundleId: "com.a", label: "" },
  ]);
  t.orderedAtvApps();
  const live = window.WebSocket.instances.at(-1);
  live.readyState = window.WebSocket.OPEN;
  const hanging = t.send({ type: "ping" });
  t.handleMessage({ data: JSON.stringify({ type: "auth_invalid" }) });
  await hanging.catch(() => {});
  window.WebSocket.instances.forEach((sock) => { sock.readyState = window.WebSocket.CLOSED; });
  t.applyEntityDiff({
    a: {
      [CFG.helpers.activity]: { s: "Idle" },
      [CFG.roles.display]: { s: "off" },
      [CFG.roles.processor]: { s: "off" },
      [CFG.roles.avr]: { s: "off" },
    },
  });
  t.startScript("shutdown");

  let empty;
  try {
    empty = bootDom({ beforeApp(view) { view.THEATER_CONFIG = undefined; } });
  } finally {
    if (empty && empty.window.TheaterApp) empty.window.TheaterApp.stop();
  }
  let stripped;
  try {
    stripped = bootDom({ stripIds: ["xbox-apps-grid", "appletv-apps-grid", "xbox-favorites-list", "appletv-favorites-list"] });
    stripped.window.__theater.renderXboxAppsStrip();
    stripped.window.__theater.renderAtvAppsStrip();
    stripped.window.__theater.renderFavoritesSettings();
    stripped.window.__theater.renderAtvFavoritesSettings();
  } finally {
    if (stripped && stripped.window.TheaterApp) stripped.window.TheaterApp.stop();
  }
});

test("untaken branch sides", async (hook) => {
  const stops = [];
  hook.after(() => {
    for (const ctx of stops) {
      if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
    }
  });

  const ctx = await boot();
  stops.push(ctx);
  const { window, document } = ctx;
  const t = window.__theater;
  const CFG = window.THEATER_CONFIG;
  const seen = new Set();
  const flat = [];
  t.flattenBrowseMedia({ can_play: true, media_content_id: "sp", title: "   " }, flat, seen);
  t.flattenBrowseMedia({ can_play: true, media_content_id: "bare-id" }, flat, seen);
  t.flattenAtvApps({ media_content_type: "app", media_content_id: "tv.sp", title: "   " }, [], new Set());
  t.flattenAtvApps({ media_content_type: "app", media_content_id: "tv.bare" }, [], new Set());

  let now = 1e15;
  window.Date.now = () => now;
  t.applyEntityDiff({
    a: {
      [CFG.helpers.activity]: { s: "Other" },
      [CFG.helpers.error]: { s: "" },
      [CFG.scripts.watch_bluray]: { s: "off" },
      [CFG.scripts.watch_streaming]: { s: "off" },
      [CFG.scripts.play_xbox]: { s: "off" },
      [CFG.scripts.shutdown]: { s: "off" },
      [CFG.scripts.resync]: { s: "off" },
    },
  });
  t.isStarting();
  t.applyEntityDiff({ a: { [CFG.scripts.watch_streaming]: { s: "on" } } });
  t.isStarting();
  t.applyEntityDiff({
    a: {
      [CFG.helpers.activity]: { s: "Watch Blu-Ray" },
      [CFG.roles.display]: { s: "off" },
      [CFG.scripts.watch_bluray]: { s: "on" },
      [CFG.scripts.watch_streaming]: { s: "off" },
    },
  });
  t.isStarting();

  t.setFavoriteApps([
    { productId: "fav-a", label: "Alpha" },
    { productId: "fav-b", label: "" },
    { productId: "fav-c", label: "" },
  ]);
  t.setXboxAppCatalog([
    { productId: "fav-b", label: "From catalog" },
    { productId: "nth", label: "No thumb" },
    { productId: "z", label: "" },
    { productId: "m", label: "Middle" },
  ]);
  t.renderFavoritesSettings();
  t.renderXboxAppsStrip();
  const favRemove = document.querySelector("#xbox-favorites-list [data-fav-remove]");
  favRemove.closest("[data-product-id]").removeAttribute("data-product-id");
  ptr(window, favRemove, "pointerdown");
  const favMove = document.querySelector("#xbox-favorites-list [data-fav-move='down']");
  if (favMove) {
    const row = favMove.closest("[data-product-id]");
    if (row) row.removeAttribute("data-product-id");
    ptr(window, favMove, "pointerdown");
  }
  document.getElementById("xbox-favorites-list").id = "xbox-favorites-list-gone";
  t.moveFavorite("fav-a", "down");
  t.renderFavoritesSettings();

  t.setBlacklistApps([{ productId: "hid", label: "" }, { productId: "hid2", label: "Shown" }]);
  t.renderBlacklistSettings();
  const blRemove = document.querySelector("[data-bl-remove]");
  blRemove.closest("[data-product-id]").removeAttribute("data-product-id");
  ptr(window, blRemove, "pointerdown");
  document.getElementById("xbox-blacklist-list").id = "xbox-blacklist-list-gone";
  t.renderBlacklistSettings();

  t.setAtvFavorites([
    { bundleId: "com.a", label: "" },
    { bundleId: "com.b", label: "Beta" },
    { label: "missing-id" },
  ]);
  t.setAtvCatalog([
    { bundleId: "com.a", label: "From TV" },
    { bundleId: "com.z", label: "" },
    { bundleId: "com.m", label: "Middle" },
    { bundleId: "com.b", label: "" },
    { bundleId: "com.empty1", label: "" },
    { bundleId: "com.empty2", label: "" },
  ]);
  t.setAtvBlacklist([{ bundleId: "com.z", label: "" }]);
  t.orderedAtvApps();
  t.renderAtvFavoritesSettings();
  const atvRemove = document.querySelector("#appletv-favorites-list [data-atv-fav-remove]");
  atvRemove.closest("[data-bundle-id]").removeAttribute("data-bundle-id");
  ptr(window, atvRemove, "pointerdown");
  const atvMove = document.querySelector("#appletv-favorites-list [data-atv-fav-move='down']");
  if (atvMove) {
    const row = atvMove.closest("[data-bundle-id]");
    if (row) row.removeAttribute("data-bundle-id");
    ptr(window, atvMove, "pointerdown");
  }
  document.getElementById("appletv-favorites-list").id = "appletv-favorites-list-gone";
  t.renderAtvFavoritesSettings();
  t.renderAtvBlacklistSettings();
  const atvBl = document.querySelector("[data-atv-bl-remove]");
  atvBl.closest("[data-bundle-id]").removeAttribute("data-bundle-id");
  ptr(window, atvBl, "pointerdown");
  document.getElementById("appletv-blacklist-list").id = "appletv-blacklist-list-gone";
  t.renderAtvBlacklistSettings();

  for (const id of ["appletv-library-picker", "appletv-blacklist-picker"]) {
    const picker = document.getElementById(id);
    picker.classList.remove("hidden");
  }
  t.renderAtvLibraryPicker();
  t.renderAtvBlacklistPicker();

  for (const [btnId, pickerId] of [
    ["xbox-favorites-add", "xbox-library-picker"],
    ["xbox-blacklist-add", "xbox-blacklist-picker"],
    ["appletv-favorites-add", "appletv-library-picker"],
    ["appletv-blacklist-add", "appletv-blacklist-picker"],
  ]) {
    document.getElementById(pickerId).id = pickerId + "-gone";
    ptr(window, document.getElementById(btnId), "pointerdown");
  }

  const list = document.getElementById("xbox-favorites-list-gone");
  list.innerHTML = "<li id='swap-a'>A</li><li id='swap-b'>B</li>";
  const swapA = document.getElementById("swap-a");
  const swapB = document.getElementById("swap-b");
  const tops = [80, 20, 20, 80];
  let topAt = 0;
  const rect = () => ({ top: tops[topAt++] || 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 });
  swapA.getBoundingClientRect = rect;
  swapB.getBoundingClientRect = rect;
  const prevFrame = window.requestAnimationFrame;
  window.requestAnimationFrame = (fn) => { fn(); return 1; };
  const swapping = t.animateFavoriteSwap(swapA, swapB);
  const child = document.createElement("span");
  swapA.appendChild(child);
  fire(window, child, "transitionend", { propertyName: "transform" });
  fire(window, swapA, "transitionend", { propertyName: "opacity" });
  fire(window, swapA, "transitionend", { propertyName: "transform" });
  fire(window, swapB, "transitionend", { propertyName: "" });
  await swapping;
  window.requestAnimationFrame = prevFrame;

  t.applyEntityDiff({
    a: {
      [CFG.roles.displayPictureMode]: { s: "cinema", a: { options: ["cinema", "unknown", ""] } },
      [CFG.roles.display]: { s: "on" },
    },
  });
  t.openSheet("jvc");
  t.launchAtvApp("com.empty1");
  t.setAtvCatalog([{ bundleId: "com.b", label: "Beta" }]);
  t.applyEntityDiff({ r: [CFG.roles.appletv] });
  t.launchAtvApp("com.b");

  t.applyEntityDiff({ r: [CFG.roles.display] });
  t.startScript("shutdown");
  t.applyEntityDiff({
    a: {
      [CFG.helpers.activity]: { s: "Idle" },
      [CFG.roles.display]: { s: "off" },
      [CFG.roles.processor]: { s: "off" },
      [CFG.roles.avr]: { s: "off" },
    },
  });
  window.WebSocket.instances.forEach((sock) => { sock.readyState = window.WebSocket.CLOSED; });
  t.clearReconnectTimer();
  t.scheduleReconnect();
  t.clearReconnectTimer();
  t.scheduleReconnect();
  t.clearReconnectTimer();

  const openBoot = await boot();
  stops.push(openBoot);
  const liveWin = openBoot.window;
  const liveDoc = openBoot.document;
  const live = liveWin.__theater;
  const liveCfg = liveWin.THEATER_CONFIG;
  const sock = liveWin.WebSocket.instances.at(-1);
  sock.readyState = liveWin.WebSocket.OPEN;
  const pendingFail = live.send({ type: "ping" });
  const failId = sock.sent.at(-1).id;
  live.handleMessage({ data: JSON.stringify({ id: failId, type: "result", success: false }) });
  await pendingFail.catch(() => {});
  const pendingEmpty = live.send({ type: "ping" });
  const emptyId = sock.sent.at(-1).id;
  live.handleMessage({ data: JSON.stringify({ id: emptyId, type: "result", success: false, error: { message: "" } }) });
  await pendingEmpty.catch(() => {});
  live.applyEntityDiff({ r: [liveCfg.roles.avr] });
  ptr(liveWin, liveDoc.getElementById("mute"), "pointerdown");
  live.render();
  const pill = liveDoc.querySelector("#status [data-device]");
  pill._pressSent = true;
  ptr(liveWin, pill, "click");
  const text = liveDoc.createTextNode("x");
  liveDoc.body.appendChild(text);
  text.dispatchEvent(new liveWin.Event("submit", { bubbles: true }));

  const clockBoot = await boot();
  stops.push(clockBoot);
  const cw = clockBoot.window;
  const ct = cw.__theater;
  const cc = cw.THEATER_CONFIG;
  let clock = 5000000;
  cw.Date.now = () => clock;
  ct.applyEntityDiff({
    a: {
      [cc.helpers.activity]: { s: "Watch Blu-Ray" },
      [cc.helpers.error]: { s: "" },
      [cc.roles.display]: { s: "off" },
      [cc.roles.processor]: { s: "off" },
      [cc.roles.avr]: { s: "off" },
      [cc.roles.xbox]: { s: "off", a: {} },
      [cc.scripts.watch_bluray]: { s: "off" },
      [cc.scripts.watch_streaming]: { s: "on" },
      [cc.scripts.play_xbox]: { s: "off" },
      [cc.scripts.shutdown]: { s: "off" },
      [cc.scripts.resync]: { s: "off" },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 450));
  ct.applyEntityDiff({
    a: {
      [cc.scripts.watch_streaming]: { s: "off" },
      [cc.roles.xbox]: {
        s: "playing",
        a: { media_duration: 40, media_position: 2, media_position_updated_at: new Date(clock).toISOString() },
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 450));
  ct.applyEntityDiff({ a: { [cc.roles.xbox]: { s: "off", a: {} } } });
  ct.startScript("watch_bluray");
  await new Promise((resolve) => setTimeout(resolve, 450));
  clock += 3000;
  await new Promise((resolve) => setTimeout(resolve, 450));
  await new Promise((resolve) => setTimeout(resolve, 450));
  clock += 200000;
  ct.applyEntityDiff({ a: { [cc.roles.processor]: { s: "on" } } });
  ptr(cw, clockBoot.document.getElementById("help"), "pointerdown");
  await new Promise((resolve) => setTimeout(resolve, 450));
  clock += 5000;
  await new Promise((resolve) => setTimeout(resolve, 450));

  let atvBrowse = 0;
  const browseBoot = await boot({
    wsHooks: {
      onSend(msg) {
        if (msg.type !== "media_player/browse_media") return null;
        if (String(msg.entity_id).includes("xbox")) {
          return { id: msg.id, type: "result", success: true, result: null };
        }
        atvBrowse += 1;
        if (atvBrowse === 1) return { id: msg.id, type: "result", success: true, result: null };
        return {
          id: msg.id,
          type: "result",
          success: true,
          result: { children: [null, {}, { media_content_id: "apps", title: "Apps" }] },
        };
      },
    },
  });
  stops.push(browseBoot);
  const bt = browseBoot.window.__theater;
  const bc = browseBoot.window.THEATER_CONFIG;
  browseBoot.window.WebSocket.instances.forEach((sock) => { sock.readyState = browseBoot.window.WebSocket.OPEN; });
  bt.applyEntityDiff({
    a: {
      [bc.roles.xbox]: { s: "playing", a: {} },
      [bc.roles.appletv]: { s: "playing", a: { source_list: ["", "Netflix"] } },
    },
  });
  await bt.refreshXboxAppCatalog();
  await bt.refreshAtvCatalog();
  await bt.refreshAtvCatalog();

  const nullStates = await boot({ states: () => null });
  stops.push(nullStates);

  const noIdle = await boot({
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes("auth.json")) {
        return { ok: true, json: async () => ({ haUrl: "http://homeassistant.local", token: "t" }) };
      }
      if (href.includes("contracts.json")) return { ok: true, json: async () => ({ Idle: {} }) };
      return { ok: false };
    },
  });
  stops.push(noIdle);
  noIdle.window.__theater.startScript("shutdown");
  noIdle.window.__theater.startKey = null;
  noIdle.window.__theater.CONTRACTS = { Idle: { required: [{ role: "display", state: "off" }] } };
  noIdle.window.__theater.states = {};
  noIdle.window.__theater.startScript("shutdown");
  noIdle.window.__theater.startKey = null;
  noIdle.window.__theater.CONTRACTS = {};
  noIdle.window.__theater.startScript("shutdown");

  const cropBoot = await boot();
  stops.push(cropBoot);
  installCanvas(cropBoot.window, "ink");
  const grid = cropBoot.document.getElementById("xbox-apps-grid");
  const blank = cropBoot.document.createElement("img");
  Object.defineProperty(blank, "naturalWidth", { get() { return 0; } });
  Object.defineProperty(blank, "naturalHeight", { get() { return 0; } });
  Object.defineProperty(blank, "complete", { get() { return false; } });
  grid.replaceChildren(blank);
  cropBoot.window.__theater.normalizeSwitcherTileCrops(grid);
  blank.dispatchEvent(new cropBoot.window.Event("load"));
  await flush();
  const logo = fakeImg(cropBoot.window, 32, 32, "http://example/logo.png");
  const logoTwin = fakeImg(cropBoot.window, 32, 32, "http://example/logo.png");
  grid.replaceChildren(logo, logoTwin);
  cropBoot.window.__theater.normalizeSwitcherTileCrops(grid);
  await flush();
  cropBoot.window.__theater.normalizeSwitcherTileCrops(grid);
  await flush();

  const artless = await boot({ stripIds: ["xbox-art", "disc-art", "appletv-art"] });
  stops.push(artless);

  const escCtx = await boot({
    extra: { "media_player.xbox": "on", "media_player.apple_tv": "on" },
    wsHooks: {
      onSend(msg) {
        if (msg.type !== "media_player/browse_media") return null;
        if (!String(msg.entity_id || "").includes("xbox")) return null;
        if (!msg.media_content_id) {
          return {
            id: msg.id,
            type: "result",
            success: true,
            result: {
              children: [
                { can_expand: true, media_content_id: "ok-folder", media_content_type: "apps" },
                { can_expand: true, media_content_id: "fail-folder", media_content_type: "apps" },
              ],
            },
          };
        }
        if (msg.media_content_id === "fail-folder") {
          return { id: msg.id, type: "result", success: false, error: { message: "boom" } };
        }
        return {
          id: msg.id,
          type: "result",
          success: true,
          result: {
            children: [
              { can_play: true, media_content_id: "APP-OK", title: "OK App", thumbnail: "/api/ok", media_content_type: "app" },
            ],
          },
        };
      },
    },
  });
  stops.push(escCtx);
  await escCtx.window.__theater.refreshXboxAppCatalog();
  const escDoc = escCtx.document;
  const escWin = escCtx.window;
  const pressKey = (key) => escDoc.dispatchEvent(new escWin.KeyboardEvent("keydown", { key, bubbles: true }));
  pressKey("Enter");
  escCtx.window.__theater.openShutdownConfirm();
  pressKey("Escape");
  assert.equal(escDoc.getElementById("shutdown-confirm").classList.contains("hidden"), true);
  escCtx.window.__theater.openXboxAppsSheet();
  await flush(4);
  pressKey("Escape");
  assert.equal(escDoc.getElementById("xbox-apps-sheet").classList.contains("hidden"), true);
  escCtx.window.__theater.openAtvAppsSheet();
  await flush(4);
  pressKey("Escape");
  assert.equal(escDoc.getElementById("appletv-apps-sheet").classList.contains("hidden"), true);
  escCtx.window.__theater.openSheet("jvc");
  pressKey("Escape");
  assert.equal(escDoc.getElementById("device-sheet").classList.contains("hidden"), true);
  escCtx.window.__theater.openSettings();
  await flush(4);
  pressKey("Escape");
  assert.equal(escDoc.getElementById("settings-sheet").classList.contains("hidden"), true);
  pressKey("Escape");

  window.WebSocket.instances.forEach((sock) => {
    sock.close = () => { throw new Error("close"); };
  });
  window.TheaterApp.stop();
});

test("config assigns the theater role map", () => {
  const { JSDOM } = require("jsdom");
  const { evalPwa } = require("./harness");
  const view = new JSDOM("<!doctype html><html></html>", {
    url: "http://127.0.0.1:8765/",
    runScripts: "outside-only",
  }).window;
  evalPwa(view, "config.js");
  assert.equal(view.THEATER_CONFIG.roles.avr, "media_player.tx_rz800");
  assert.equal(view.THEATER_CONFIG.scripts.shutdown, "script.theater_shutdown");
});

test("config-driven edge cases cover fallback branches", async (hook) => {
  const stops = [];
  hook.after(() => {
    for (const ctx of stops) {
      if (ctx && ctx.window.TheaterApp) ctx.window.TheaterApp.stop();
    }
  });

  const edge = await boot({
    mutateConfig(cfg) {
      delete cfg.roles.processor;
      cfg.activities.push({ id: "", label: "Bare" });
      cfg.pills = [
        { id: "bare", label: "Bare" },
        { id: "only-act", label: "Only", roles: ["xbox"], exclusive: "grp", activity: "watch_streaming" },
      ];
    },
  });
  stops.push(edge);
  const et = edge.window.__theater;
  et.applyEntityDiff({ a: { "input_select.theater_activity": { s: "Idle" } } });
  et.render();
  assert.ok(edge.document.querySelector('[data-device="only-act"]'));
  et.startScript("watch_bluray");
  et.startScript("watch_bluray");
  et.applySheetHeading("");

  const noPills = await boot({
    stripIds: ["device-sheet", "device-title", "device-kicker"],
    mutateConfig(cfg) {
      delete cfg.scripts;
      cfg.pills = null;
    },
  });
  stops.push(noPills);
  const nt = noPills.window.__theater;
  nt.sheetDevice = "jvc";
  nt.renderSheet(true);
  nt.applySheetHeading("");
  same(nt.visiblePills(), []);
});
