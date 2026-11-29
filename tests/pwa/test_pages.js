"use strict";

const fs = require("fs");
const path = require("path");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const PWA = path.resolve(__dirname, "..", "..", "pwa");
const indexHtml = fs.readFileSync(path.join(PWA, "index.html"), "utf8");
const printHtml = fs.readFileSync(path.join(PWA, "print-qr.html"), "utf8");
const css = fs.readFileSync(path.join(PWA, "styles.css"), "utf8");
const inline = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const themeScript = inline[0];
const standaloneScript = inline[1];

function themeOf({ url, stored, breakSearch, breakStorage }) {
  const window = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: url || "http://127.0.0.1:8765/",
    runScripts: "outside-only",
  }).window;
  if (breakSearch) window.URLSearchParams = function URLSearchParams() { throw new Error("search"); };
  if (stored) window.localStorage.setItem("theater.theme", stored);
  if (breakStorage) window.localStorage.getItem = () => { throw new Error("storage"); };
  window.eval(themeScript);
  return window.document.documentElement.getAttribute("data-theme");
}

function standaloneOf({ standalone, match }) {
  const window = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "http://127.0.0.1:8765/",
    runScripts: "outside-only",
  }).window;
  if (standalone) {
    Object.defineProperty(window.navigator, "standalone", { configurable: true, get() { return true; } });
  }
  if (match === "missing") window.matchMedia = undefined;
  else {
    window.matchMedia = (query) => ({ matches: match ? query.includes(match) : false, media: query });
  }
  window.eval(standaloneScript);
  return {
    className: window.document.documentElement.className,
    height: window.document.documentElement.style.getPropertyValue("--app-height"),
  };
}

test("theme script uses the query, then storage, then ember", () => {
  assert.equal(themeOf({ url: "http://127.0.0.1:8765/?theme=void", stored: "phosphor" }), "void");
  assert.equal(themeOf({ url: "http://127.0.0.1:8765/?theme=nope", stored: "abyss" }), "abyss");
  assert.equal(themeOf({ url: "http://127.0.0.1:8765/?theme=phosphor" }), "phosphor");
  assert.equal(themeOf({ stored: "ember" }), "ember");
  assert.equal(themeOf({ stored: "nope" }), "ember");
  assert.equal(themeOf({}), "ember");
  assert.equal(themeOf({ breakSearch: true, stored: "void" }), "void");
  assert.equal(themeOf({ breakSearch: true, breakStorage: true }), "ember");
});

test("standalone script sets the home-screen class for each display mode", () => {
  assert.deepEqual(standaloneOf({ standalone: true, match: "missing" }), {
    className: "standalone",
    height: "100vh",
  });
  assert.equal(standaloneOf({ match: "standalone" }).className, "standalone");
  assert.equal(standaloneOf({ match: "fullscreen" }).height, "100vh");
  assert.equal(standaloneOf({ match: "minimal-ui" }).className, "standalone");
  assert.equal(standaloneOf({ match: "" }).className, "");
  assert.equal(standaloneOf({ match: "missing" }).className, "");
});

test("print page shows the theater URL and prints from the button", async () => {
  const dom = new JSDOM(printHtml, {
    url: "http://127.0.0.1:8765/print-qr.html",
    runScripts: "dangerously",
    beforeParse(win) {
      win.fetch = async () => ({
        ok: true,
        json: async () => ({ publicUrl: "http://127.0.0.1:8765/" }),
      });
    },
  });
  const { window } = dom;
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const doc = window.document;
  assert.equal(doc.title, "Home Theater IP Control — print QR");
  assert.equal(doc.querySelector("img.qr").getAttribute("src"), "/qr.svg");
  assert.equal(doc.querySelector(".url").textContent, "http://127.0.0.1:8765");
  assert.equal(doc.querySelectorAll("ol li").length, 3);
  assert.match(printHtml, /@media print[\s\S]*\.screen-only\s*\{\s*display:\s*none/);
  let printed = 0;
  window.print = () => { printed += 1; };
  doc.querySelector("button").dispatchEvent(new window.Event("click", { bubbles: true }));
  if (!printed) doc.querySelector("button").click();
  assert.equal(printed, 1);
  window.close();
});

test("theme and layout rules follow data-theme, width, and standalone", () => {
  assert.match(css, /html\[data-theme="ember"\]/);
  assert.match(css, /html\[data-theme="void"\]/);
  assert.match(css, /html\[data-theme="phosphor"\]/);
  assert.match(css, /html\[data-theme="abyss"\]/);
  assert.match(css, /@media \(min-width: 700px\)[\s\S]*\.foot \{ display: block/);
  assert.match(css, /@media \(max-width: 379px\)[\s\S]*\.status \{ grid-template-columns: repeat\(3, 1fr\)/);
  assert.match(css, /html\.standalone \.foot \{ display: none !important; \}/);
  assert.match(css, /@media \(display-mode: standalone\), \(display-mode: fullscreen\), \(display-mode: minimal-ui\)[\s\S]*\.foot \{ display: none !important; \}/);

  const window = new JSDOM("<!doctype html><html data-theme='abyss' class='standalone'><body><p class='foot'>note</p><div class='status'></div></body></html>", {
    url: "http://127.0.0.1:8765/",
  }).window;
  const style = window.document.createElement("style");
  style.textContent = css;
  window.document.head.appendChild(style);
  const root = window.document.documentElement;
  const bg = window.getComputedStyle(root).getPropertyValue("--bg").trim();
  const foot = window.getComputedStyle(window.document.querySelector(".foot")).display;
  assert.equal(bg, "#03050a");
  assert.equal(foot, "none");
  root.setAttribute("data-theme", "ember");
  root.classList.remove("standalone");
  assert.equal(window.getComputedStyle(root).getPropertyValue("--bg").trim(), "#050506");
  window.close();
});
