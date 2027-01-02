import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createApp } = require("./server.js");

test("serves VideoLoader landing page and static assets", async () => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, version: "5.0.0" });
    assert.equal(healthRes.headers.get("x-powered-by"), null);
    assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(healthRes.headers.get("x-frame-options"), "SAMEORIGIN");

    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get("x-powered-by"), null);
    assert.equal(indexRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(indexRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(indexRes.headers.get("x-frame-options"), "SAMEORIGIN");
    const html = await indexRes.text();
    assert.match(html, /VideoLoader/);
    assert.match(html, /live-demo/);
    assert.match(html, /5\.0\.0/);

    const popupRes = await fetch(`${base}/popup.html`);
    assert.equal(popupRes.status, 200);
    assert.match(await popupRes.text(), /popup\.js/);

    const popupCssRes = await fetch(`${base}/popup.css`);
    assert.equal(popupCssRes.status, 200);
    assert.match(popupCssRes.headers.get("content-type") || "", /css/);

    const popupJsRes = await fetch(`${base}/popup.js`);
    assert.equal(popupJsRes.status, 200);
    assert.match(popupJsRes.headers.get("content-type") || "", /javascript/);

    const stageRes = await fetch(`${base}/demo-stage.html`);
    assert.equal(stageRes.status, 200);
    assert.match(await stageRes.text(), /__vlDemo/);

    const localeRes = await fetch(`${base}/_locales/ru/messages.json`);
    assert.equal(localeRes.status, 200);
    const ru = await localeRes.json();
    assert.ok(ru.ui_url_btn && ru.ui_downloading);

    const logoRes = await fetch(`${base}/logo.png`);
    assert.equal(logoRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("GitHub Pages docs/ subpath serves live popup without 404", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const express = require("express");

  assert.equal(fs.existsSync(path.join(process.cwd(), "docs", ".nojekyll")), true);

  const ghApp = express();
  ghApp.use("/VideoLoader", express.static(path.join(process.cwd(), "docs"), { extensions: ["html"] }));
  const server = await new Promise((resolve) => {
    const s = ghApp.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/VideoLoader`;

    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    const indexHtml = await indexRes.text();
    assert.doesNotMatch(indexHtml, /href="\/popup\.html"/);
    assert.match(indexHtml, /href="popup\.html"/);

    for (const rel of ["popup.html", "popup.css", "popup.js", "parser.js", "_locales/ru/messages.json", "_locales/en/messages.json"]) {
      const r = await fetch(`${base}/${rel}`);
      assert.equal(r.status, 200, `Expected 200 for ${rel} on GitHub Pages subpath`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

