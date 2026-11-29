"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { evalPwa, fire } = require("./harness");

function dom() {
  const window = new JSDOM("<!doctype html><button id='b'>Go</button><div id='plain'></div>", {
    url: "http://127.0.0.1:8765/",
    runScripts: "outside-only",
  }).window;
  evalPwa(window, "controls.js");
  return { window, C: window.TheaterControls, button: window.document.getElementById("b") };
}

function ptr(window, el, type, props) {
  fire(window, el, type, Object.assign({ pointerType: "touch", button: 0, clientX: 10, clientY: 10 }, props));
}

test("isIos covers phone, desktop, and Mac touch", () => {
  const { C } = dom();
  assert.equal(C.isIos({ userAgent: "", platform: "Win32", maxTouchPoints: 0 }), false);
  assert.equal(C.isIos({ userAgent: "iPhone", platform: "", maxTouchPoints: 0 }), true);
  assert.equal(C.isIos({ userAgent: "iPad", platform: "iPad" }), true);
  assert.equal(C.isIos({ userAgent: "iPod", platform: "iPod" }), true);
  assert.equal(C.isIos({ userAgent: "Mozilla", platform: "MacIntel", maxTouchPoints: 2 }), true);
  assert.equal(C.isIos({ userAgent: "Mozilla", platform: "MacIntel", maxTouchPoints: 0 }), false);
  assert.equal(C.isIos({ userAgent: "Mozilla", platform: "MacIntel" }), false);
  assert.equal(C.isIos({ platform: "MacIntel", maxTouchPoints: 5 }), true);
  assert.equal(typeof C.isIos(), "boolean");
});

test("haptic overlay and pulse edge cases", () => {
  const { window, C, button } = dom();
  assert.equal(C.ensureHapticOverlay(null), null);
  assert.equal(C.ensureHapticOverlay({}), null);
  const bare = { querySelector() { return null; }, ownerDocument: null, appendChild() {} };
  assert.equal(C.ensureHapticOverlay(bare, {}), null);
  const made = C.ensureHapticOverlay(button);
  assert.equal(made.className, "haptic-switch");
  assert.equal(C.ensureHapticOverlay(button), made);
  assert.equal(C.hapticHitTarget(null), null);
  const plainObj = {};
  assert.equal(C.hapticHitTarget(plainObj), plainObj);
  assert.equal(C.hapticHitTarget(button), made);
  const plain = window.document.getElementById("plain");
  assert.equal(C.hapticHitTarget(plain), plain);
  C.hapticPulse({ vibrate() { throw new Error("no haptic"); } });
  C.hapticPulse({});
  let pulsed = 0;
  C.hapticPulse({ vibrate() { pulsed += 1; } });
  assert.equal(pulsed, 1);
});

test("bindImmediate option matrix", () => {
  const { window, C, button } = dom();
  const hits = [];
  let pulses = 0;
  C.bindImmediate(button, () => hits.push("go"));
  ptr(window, button, "pointerdown", { pointerType: "mouse", button: 2 });
  assert.deepEqual(hits, []);
  button.disabled = true;
  ptr(window, button, "pointerdown");
  button.disabled = false;
  ptr(window, button, "pointerdown", { pointerType: "mouse", button: 0 });
  fire(window, button, "click");
  fire(window, button, "click");
  button.disabled = true;
  fire(window, button, "click");
  button.disabled = false;
  assert.deepEqual(hits, ["go", "go"]);

  const iosBtn = window.document.createElement("button");
  window.document.body.appendChild(iosBtn);
  C.bindImmediate(iosBtn, () => hits.push("ios"), {
    ios: true,
    hapticPulse() { pulses += 1; },
  });
  ptr(window, iosBtn.querySelector(".haptic-switch"), "pointerdown");
  assert.equal(pulses, 0);
  assert.ok(hits.includes("ios"));

  const custom = window.document.createElement("button");
  window.document.body.appendChild(custom);
  C.bindImmediate(custom, () => hits.push("pulse"), {
    ios: false,
    nav: { userAgent: "Android", platform: "Linux", maxTouchPoints: 1 },
    hapticPulse() { pulses += 1; },
  });
  ptr(window, custom, "pointerdown");
  assert.equal(pulses, 1);
});

test("falsy navigator and a missing haptic target", () => {
  const { window, C } = dom();
  const nav = Object.getOwnPropertyDescriptor(window, "navigator");
  Object.defineProperty(window, "navigator", { configurable: true, get() { return undefined; } });
  assert.equal(C.isIos(), false);
  C.hapticPulse();
  Object.defineProperty(window, "navigator", nav);
  const hosted = {
    querySelector() { return null; },
    ownerDocument: window.document,
    appendChild() {},
  };
  assert.ok(C.ensureHapticOverlay(hosted));
  const orphan = { querySelector() { return null; }, ownerDocument: null, appendChild() {} };
  assert.equal(C.ensureHapticOverlay(orphan, null).tagName, "INPUT");
  const dead = {
    disabled: false,
    querySelector() { return null; },
    appendChild() {},
    addEventListener() {},
    ownerDocument: {},
  };
  C.bindImmediate(dead, () => {}, { ios: true });
});

test("bindDoubleTap tracks movement, cancel, and the second tap", () => {
  const { window, C, button } = dom();
  const hits = [];
  let pulses = 0;
  C.bindDoubleTap(button, () => hits.push("double"), {
    windowMs: 500,
    movePx: 8,
    hapticPulse() { pulses += 1; },
  });
  ptr(window, button, "pointermove", { clientX: 40, clientY: 40 });
  ptr(window, button, "pointerup");
  button.disabled = true;
  ptr(window, button, "pointerdown");
  button.disabled = false;
  ptr(window, button, "pointerdown", { pointerType: "mouse", button: 2 });
  ptr(window, button, "pointerdown", { clientX: 2, clientY: 2 });
  ptr(window, button, "pointermove", { clientX: 4, clientY: 3 });
  ptr(window, button, "pointermove", { clientX: 30, clientY: 30 });
  ptr(window, button, "pointerup", { clientX: 30, clientY: 30 });
  ptr(window, button, "pointerdown", { clientX: 1, clientY: 1 });
  button.disabled = true;
  ptr(window, button, "pointerup");
  button.disabled = false;
  ptr(window, button, "pointerdown", { clientX: 1, clientY: 1 });
  fire(window, button, "pointercancel");
  ptr(window, button, "pointerdown", { clientX: 5, clientY: 5 });
  ptr(window, button, "pointerup", { clientX: 5, clientY: 5 });
  ptr(window, button, "pointerdown", { clientX: 5, clientY: 5 });
  ptr(window, button, "pointerup", { clientX: 5, clientY: 5 });
  const click = fire(window, button, "click");
  assert.equal(click.defaultPrevented, true);
  assert.equal(hits.length, 1);
  const keyClick = fire(window, button, "click", { detail: 0 });
  assert.equal(keyClick.defaultPrevented, false);
  assert.equal(hits.length, 2);
  button.disabled = true;
  fire(window, button, "click", { detail: 0 });
  assert.equal(hits.length, 2);
  button.disabled = false;
  assert.equal(pulses, 1);
  assert.equal(button.classList.contains("pressed"), true);

  const defaults = window.document.createElement("button");
  window.document.body.appendChild(defaults);
  C.bindDoubleTap(defaults, () => hits.push("default"));
  ptr(window, defaults, "pointerdown");
  ptr(window, defaults, "pointerup");
  ptr(window, defaults, "pointerdown");
  ptr(window, defaults, "pointerup");
  assert.equal(hits.filter((h) => h === "default").length, 1);
});
