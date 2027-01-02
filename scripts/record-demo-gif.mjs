#!/usr/bin/env node
/**
 * Record crisp docs/demo.gif and docs/demo-en.gif directly from the live VideoLoader 5.0.0 UI.
 *
 * Usage:
 *   node scripts/record-demo-gif.mjs                # records both RU (demo.gif) and EN (demo-en.gif)
 *   node scripts/record-demo-gif.mjs --theme=dark   # dark theme variant
 *
 * Requirements:
 *   - Playwright (`playwright` or `playwright-core`) OR pre-installed Chromium
 *   - `ffmpeg` in PATH to assemble PNG frames into a sharp palette-optimized GIF
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createApp } = require("../server.js");

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const themeArg = process.argv.find((a) => a.startsWith("--theme="));
const THEME = themeArg ? themeArg.split("=")[1] : "light";
const FPS = 12;

function buildTimeline() {
  const frames = [];
  // 1. Idle (8 frames)
  for (let i = 0; i < 8; i++) frames.push({ phase: "idle", rip: 0 });
  // 2. Tap URL pill & paste link (6 frames)
  for (let i = 0; i < 6; i++) frames.push({ phase: "paste", rip: 0 });
  // 3. Smooth download 0% -> 99% with expanding concentric ripples (30 frames)
  for (let i = 0; i < 30; i++) {
    const ratio = i / 29;
    const eased = 1 - Math.pow(1 - ratio, 1.45);
    frames.push({ phase: "busy", pct: Math.min(99, Math.round(eased * 100)), rip: (i * 0.075) % 1 });
  }
  // 4. Completed checkmark state (18 frames)
  for (let i = 0; i < 18; i++) frames.push({ phase: "done", rip: 0 });
  // 5. Return to idle (6 frames)
  for (let i = 0; i < 6; i++) frames.push({ phase: "idle", rip: 0 });
  return frames;
}

async function loadPlaywright() {
  for (const mod of ["playwright", "playwright-core"]) {
    try {
      return await import(mod);
    } catch { /* try next */ }
  }
  throw new Error("Playwright not found. Install it once via: npm install -D playwright");
}

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function recordVariant(browser, baseUrl, lang, outFile) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `vl-gif-${lang}-`));
  const page = await browser.newPage({ viewport: { width: 448, height: 590 }, deviceScaleFactor: 2 });
  await page.goto(`${baseUrl}/demo-stage.html?lang=${lang}&theme=${THEME}`, { waitUntil: "networkidle" });

  const timeline = buildTimeline();
  for (let i = 0; i < timeline.length; i++) {
    await page.evaluate((step) => window.__vlDemo.setFrame(step), timeline[i]);
    await page.waitForTimeout(30);
    const framePath = path.join(tmpDir, `frame_${String(i).padStart(3, "0")}.png`);
    await page.screenshot({ path: framePath });
  }
  await page.close();

  const outPath = path.join(ROOT, "docs", outFile);
  if (hasFfmpeg()) {
    const palette = path.join(tmpDir, "palette.png");
    execFileSync("ffmpeg", [
      "-y", "-framerate", String(FPS),
      "-i", path.join(tmpDir, "frame_%03d.png"),
      "-vf", "fps=" + FPS + ",scale=460:-1:flags=lanczos,palettegen=stats_mode=diff",
      palette,
    ], { stdio: "ignore" });
    execFileSync("ffmpeg", [
      "-y", "-framerate", String(FPS),
      "-i", path.join(tmpDir, "frame_%03d.png"),
      "-i", palette,
      "-lavfi", "fps=" + FPS + ",scale=460:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3",
      outPath,
    ], { stdio: "ignore" });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.log(`Generated ${path.relative(ROOT, outPath)}`);
  } else {
    console.log(`ffmpeg not found in PATH. PNG frames saved to: ${tmpDir}`);
    console.log(`Run manually: ffmpeg -y -framerate ${FPS} -i "${tmpDir}/frame_%03d.png" "${outPath}"`);
  }
}

async function main() {
  const pw = await loadPlaywright();
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await pw.chromium.launch({ headless: true });

  try {
    await recordVariant(browser, baseUrl, "ru", "demo.gif");
    await recordVariant(browser, baseUrl, "en", "demo-en.gif");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
