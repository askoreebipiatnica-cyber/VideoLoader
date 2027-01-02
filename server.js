"use strict";

const express = require("express");
const path = require("path");

const ROOT_DIR = __dirname;
const DOCS_DIR = path.join(ROOT_DIR, "docs");
const LOCALES_DIR = path.join(ROOT_DIR, "_locales");
const ICONS_DIR = path.join(ROOT_DIR, "icons");

const POPUP_FILES = new Map([
  ["/popup.html", "popup.html"],
  ["/popup.css", "popup.css"],
  ["/popup.js", "popup.js"],
  ["/parser.js", "parser.js"],
  ["/manifest.json", "manifest.json"],
]);

function createApp() {
  const app = express();
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true, version: "5.0.0" });
  });

  // Expose extension popup assets explicitly for live Preview & demo-stage.html
  for (const [route, file] of POPUP_FILES.entries()) {
    app.get(route, (_req, res) => {
      res.sendFile(path.join(ROOT_DIR, file));
    });
  }
  app.use("/_locales", express.static(LOCALES_DIR));
  app.use("/icons", express.static(ICONS_DIR));

  // Main landing page & docs assets
  app.use(express.static(DOCS_DIR, { extensions: ["html"] }));

  app.get("/", (_req, res) => {
    res.sendFile(path.join(DOCS_DIR, "index.html"));
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "127.0.0.1";
  const app = createApp();
  const server = app.listen(port, host, () => {
    console.log(`VideoLoader server running on http://${host}:${port}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { createApp };
