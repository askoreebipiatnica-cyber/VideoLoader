"use strict";
/* Локальный помощник VideoLoader: принимает URL от расширения, качает через yt-dlp,
 * отдаёт готовый файл. Только localhost (127.0.0.1). Запуск: run-helper.bat / run-helper.sh */
const http = require("http");
const { spawn, execFile } = require("child_process");
const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");
const fs = require("fs");
const path = require("path");

const DEFAULT_PORT = parseInt(process.env.VL_PORT || "8765", 10);
const DIR = __dirname;
const OUT = path.resolve(DIR, "out");
const MAX_RUNNING = 2;
const MAX_BODY_BYTES = 4096;
const MAX_CHILD_OUTPUT_BYTES = 64 * 1024;
const MAX_REDIRECT_HOPS = 5;
const STATUS_CACHE_TTL_MS = 45_000;
const DOWNLOAD_TIMEOUT_MS = 240_000;
const OUT_TTL_MS = 3600_000;
const MAX_OUT_MB = Math.max(1, parseInt(process.env.VL_MAX_OUT_MB || "2048", 10) || 2048);
const MAX_OUT_BYTES = MAX_OUT_MB * 1024 * 1024;
const DOWNLOAD_RATE_LIMIT = new Map(); // ip -> { count, resetTime }
const DOWNLOAD_RATE_LIMIT_MAX = 10;
const DOWNLOAD_RATE_WINDOW = 60 * 1000;
const ALLOWED_COOKIE_BROWSERS = new Set(["chrome", "edge", "firefox", "brave", "opera", "vivaldi"]);
const MEDIA_EXT_RE = /\.(mp4|webm|mp3|m4a|wav|ogg|flac|mov|mkv)$/i;
const CONTENT_TYPES = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};
const activeChildren = new Set();
let running = 0;

function parseAllowedOrigins(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveCookiesBrowser(raw) {
  const v = String(raw || "").trim().toLowerCase();
  return ALLOWED_COOKIE_BROWSERS.has(v) ? v : "";
}

function resolveYtdlp() {
  const candidates = [
    path.resolve(DIR, "..", "yt-dlp.exe"),
    path.resolve(DIR, "..", "yt-dlp"),
    path.resolve(DIR, "yt-dlp.exe"),
    path.resolve(DIR, "yt-dlp"),
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch { /* ignore */ }
  }
  return "yt-dlp";
}

const YTDLP = resolveYtdlp();
fs.mkdirSync(OUT, { recursive: true });

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function isHostAllowed(req, port) {
  const host = String((req.headers && req.headers.host) || "").trim().toLowerCase();
  if (!host) return false;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function extOriginOk(req, allowedOrigins) {
  const o = String((req.headers && req.headers.origin) || "").trim();
  if (!o) return true; // local / non-browser calls without Origin (still gated by Host + Sec-Fetch-Site)
  if (allowedOrigins && allowedOrigins.length > 0) {
    return allowedOrigins.includes(o);
  }
  return /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(o);
}

function isCrossSiteFetch(req) {
  const sfs = String((req.headers && req.headers["sec-fetch-site"]) || "").trim().toLowerCase();
  return sfs === "cross-site";
}

function sha256(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest();
}

function checkAuth(req, helperToken) {
  // If VL_HELPER_TOKEN is explicitly configured, enforce timing-safe Bearer authentication via SHA-256 digests
  if (!helperToken) return true;
  const auth = String((req.headers && req.headers.authorization) || "");
  const expected = `Bearer ${helperToken}`;
  return crypto.timingSafeEqual(sha256(auth), sha256(expected));
}

function isJsonContentType(req) {
  const ct = String((req.headers && req.headers["content-type"]) || "").trim().toLowerCase();
  return ct === "application/json" || ct.startsWith("application/json;");
}

function checkRateLimit(ip) {
  const now = Date.now();
  // Prune expired entries to prevent unbounded memory growth
  if (DOWNLOAD_RATE_LIMIT.size > 100) {
    for (const [k, v] of DOWNLOAD_RATE_LIMIT.entries()) {
      if (now > v.resetTime) DOWNLOAD_RATE_LIMIT.delete(k);
    }
  }
  const key = ip || "local";
  const entry = DOWNLOAD_RATE_LIMIT.get(key);
  if (!entry || now > entry.resetTime) {
    DOWNLOAD_RATE_LIMIT.set(key, { count: 1, resetTime: now + DOWNLOAD_RATE_WINDOW });
    return true;
  }
  if (entry.count >= DOWNLOAD_RATE_LIMIT_MAX) return false;
  entry.count++;
  return true;
}

const serving = new Map(); // filename -> active stream count
function servingAdd(name) {
  serving.set(name, (serving.get(name) || 0) + 1);
}
function servingRelease(name) {
  const n = (serving.get(name) || 1) - 1;
  if (n <= 0) serving.delete(name);
  else serving.set(name, n);
}

function enforceOutQuota(maxBytes, outDir) {
  const targetDir = outDir || OUT;
  const limit = Number.isFinite(maxBytes) && maxBytes >= 0 ? maxBytes : MAX_OUT_BYTES;
  try {
    const entries = [];
    let total = 0;
    for (const f of fs.readdirSync(targetDir)) {
      if (f.startsWith(".job-")) continue;
      const p = path.resolve(targetDir, f);
      if (!p.startsWith(targetDir + path.sep)) continue;
      let lst;
      try { lst = fs.lstatSync(p); } catch { continue; }
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
      total += lst.size;
      if (!serving.has(f)) {
        entries.push({ name: f, path: p, size: lst.size, mtimeMs: lst.mtimeMs });
      }
    }
    if (total <= limit) return { total, deleted: 0 };
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let deleted = 0;
    for (const e of entries) {
      if (total <= limit) break;
      try {
        fs.unlinkSync(e.path);
        total -= e.size;
        deleted++;
      } catch { /* already deleted */ }
    }
    return { total, deleted };
  } catch {
    return { total: 0, deleted: 0 };
  }
}

function sweep(outDir, maxBytes) {
  const targetDir = outDir || OUT;
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(targetDir)) {
      if (serving.has(f)) continue;
      const p = path.resolve(targetDir, f);
      if (!p.startsWith(targetDir + path.sep)) continue;
      let lst;
      try { lst = fs.lstatSync(p); } catch { continue; }
      if (f.startsWith(".job-") && lst.isDirectory()) {
        if (now - lst.mtimeMs > OUT_TTL_MS) {
          try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
        }
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      if (lst.isFile() && now - lst.mtimeMs > OUT_TTL_MS) {
        try { fs.unlinkSync(p); } catch { /* already deleted */ }
      }
    }
    enforceOutQuota(maxBytes != null ? maxBytes : MAX_OUT_BYTES, targetDir);
  } catch { /* non-critical */ }
}

function isBlockedIpv4(ip) {
  const parts = String(ip).split(".").map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function expandIpv6(ip) {
  let s = String(ip || "").toLowerCase();
  const zoneIdx = s.indexOf("%");
  if (zoneIdx >= 0) s = s.slice(0, zoneIdx);
  if (s.includes(".")) return null; // handled separately (e.g. ::ffff:a.b.c.d)
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const fill = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (fill < 0) return null;
  const full = [...left, ...Array(fill).fill("0"), ...right];
  if (full.length !== 8) return null;
  const nums = full.map((g) => parseInt(g, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function isBlockedIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!ip) return true;
  if (ip.startsWith("::ffff:")) return true; // block all IPv4-mapped IPv6 addresses
  const ver = net.isIP(ip);
  if (ver === 4) return isBlockedIpv4(ip);
  if (ver === 6) {
    const nums = expandIpv6(ip);
    if (!nums) return true;
    const allZero = nums.every((n) => n === 0);
    if (allZero) return true; // ::
    const isLoopback = nums.slice(0, 7).every((n) => n === 0) && nums[7] === 1;
    if (isLoopback) return true; // ::1
    if ((nums[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((nums[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((nums[0] & 0xff00) === 0xff00) return true; // multicast ff00::/8
    return false;
  }
  return true;
}

function isBlockedHostname(hostname) {
  const h = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h.startsWith("::ffff:")) return true;
  if (net.isIP(h)) return isBlockedIp(h);
  return false;
}

function isSafeHttpUrl(raw) {
  if (typeof raw !== "string" || raw.length < 8 || raw.length > 2048) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (isBlockedHostname(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

async function validatePublicUrl(raw, lookupFn) {
  if (!isSafeHttpUrl(raw)) return { ok: false, error: "bad url" };
  let u;
  try { u = new URL(raw); } catch { return { ok: false, error: "bad url" }; }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    return isBlockedIp(host) ? { ok: false, error: "blocked url" } : { ok: true, url: u.toString() };
  }
  const doLookup = lookupFn || ((h) => dns.lookup(h, { all: true, verbatim: true }));
  let addrs;
  try {
    addrs = await doLookup(host);
  } catch {
    return { ok: false, error: "host resolution failed" };
  }
  if (!Array.isArray(addrs) || addrs.length === 0) {
    return { ok: false, error: "host resolution failed" };
  }
  for (const a of addrs) {
    if (!a || isBlockedIp(a.address)) {
      return { ok: false, error: "blocked url" };
    }
  }
  return { ok: true, url: u.toString() };
}

async function checkRedirectsSafe(initialUrl, opts) {
  const lookupFn = opts && opts.lookupFn;
  const fetchFn = (opts && opts.fetchFn) || globalThis.fetch;
  let current = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const checked = await validatePublicUrl(current, lookupFn);
    if (!checked.ok) return checked;
    if (typeof fetchFn !== "function") return checked;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error("timeout")), 5000);
    let r;
    try {
      r = await fetchFn(current, {
        method: "HEAD",
        redirect: "manual",
        signal: ctrl.signal,
      });
    } catch {
      // Do not break legitimate video sites that drop/block HEAD requests without redirecting
      return checked;
    } finally {
      clearTimeout(timer);
    }

    if (r && r.status >= 300 && r.status < 400) {
      const loc = r.headers && typeof r.headers.get === "function" ? r.headers.get("location") : "";
      if (!loc) return { ok: true, url: current };
      if (hop === MAX_REDIRECT_HOPS) return { ok: false, error: "too many redirects" };
      let nextUrl;
      try { nextUrl = new URL(loc, current).toString(); } catch { return { ok: false, error: "bad redirect" }; }
      const nextCheck = await validatePublicUrl(nextUrl, lookupFn);
      if (!nextCheck.ok) return nextCheck;
      current = nextCheck.url;
      continue;
    }

    // 2xx or 403/405/etc. without redirect: original host already validated
    return { ok: true, url: current };
  }
  return { ok: false, error: "too many redirects" };
}

function isAllowedMediaFilename(name) {
  if (typeof name !== "string" || !name || name.length > 200) return false;
  if (name.startsWith(".")) return false;
  if (/[\\/\x00-\x1f\x7f]/.test(name)) return false;
  if (name.includes("..")) return false;
  if (path.basename(name) !== name) return false;
  if (!MEDIA_EXT_RE.test(name)) return false;
  return true;
}

function isRegularFileInsideDir(filePath, baseDir) {
  try {
    const realBase = fs.realpathSync(baseDir);
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return { ok: false, reason: "forbidden" };
    const realFile = fs.realpathSync(filePath);
    if (!realFile.startsWith(realBase + path.sep)) return { ok: false, reason: "forbidden" };
    return { ok: true, realFile, stat: lst };
  } catch (e) {
    if (e && e.code === "ENOENT") return { ok: false, reason: "not_found" };
    return { ok: false, reason: "forbidden" };
  }
}

function sanitizeHeaderFilename(name) {
  return String(name || "video.mp4").replace(/[\r\n"\\;]/g, "_");
}

function makeAsciiFallbackFilename(name) {
  const raw = String(name || "video.mp4");
  const extMatch = raw.match(MEDIA_EXT_RE);
  const ext = extMatch ? extMatch[0].toLowerCase() : ".mp4";
  const stem = extMatch ? raw.slice(0, -extMatch[0].length) : raw;
  const asciiStem = stem
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/[\r\n"\\;/<>:*?|]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._\s]+|[._\s]+$/g, "")
    .slice(0, 80);
  return (asciiStem || "video") + ext;
}

function formatContentDisposition(name) {
  const ascii = sanitizeHeaderFilename(makeAsciiFallbackFilename(name));
  const encoded = encodeURIComponent(String(name || "video.mp4")).replace(/['()*]/g, (c) =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function killProcessTree(child) {
  if (!child || !Number.isInteger(child.pid) || child.pid <= 0) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (process.platform === "win32") {
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (err) => {
      if (err) {
        try { child.kill(); } catch { /* ignore */ }
      }
    });
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
  }
  const escalate = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    }
  }, 3000);
  if (typeof escalate.unref === "function") escalate.unref();
}

function createLimitedCollector(maxBytes) {
  const chunks = [];
  let size = 0;
  return {
    push(chunk) {
      if (size >= maxBytes) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - size;
      if (buf.length <= remaining) {
        chunks.push(buf);
        size += buf.length;
      } else {
        chunks.push(buf.subarray(0, remaining));
        size = maxBytes;
      }
    },
    toString() {
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

function buildYtDlpArgs(url, cookiesBrowser, outDir) {
  const targetDir = outDir || OUT;
  const tpl = path.join(targetDir, "%(title).60s-%(id)s.%(ext)s");
  const args = [
    "--no-playlist", "--no-warnings", "--no-progress",
    "-f", "best[ext=mp4]/best",
  ];
  const browser = resolveCookiesBrowser(cookiesBrowser);
  if (browser) args.push("--cookies-from-browser", browser);
  args.push("-o", tpl, "--print", "after_move:filepath", "--", url);
  return args;
}

function moveCompletedFileToOut(realSrc, outDir) {
  const targetDir = outDir || OUT;
  const rawBase = path.basename(realSrc);
  const extMatch = rawBase.match(MEDIA_EXT_RE);
  if (!extMatch) return { ok: false, error: "disallowed output extension" };
  const ext = extMatch[0].toLowerCase();
  const safeStem = rawBase
    .slice(0, -ext.length)
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 120) || "video";
  let destName = safeStem + ext;
  let dest = path.resolve(targetDir, destName);
  if (!isAllowedMediaFilename(destName) || fs.existsSync(dest)) {
    const suffix = "-" + crypto.randomBytes(4).toString("hex");
    destName = safeStem.slice(0, 100) + suffix + ext;
    dest = path.resolve(targetDir, destName);
  }
  const realBase = fs.realpathSync(targetDir);
  if (!dest.startsWith(realBase + path.sep) && !dest.startsWith(targetDir + path.sep)) {
    return { ok: false, error: "forbidden output path" };
  }
  try {
    fs.renameSync(realSrc, dest);
  } catch {
    fs.copyFileSync(realSrc, dest);
    fs.unlinkSync(realSrc);
  }
  const verified = isRegularFileInsideDir(dest, targetDir);
  if (!verified.ok || verified.stat.size <= 0) {
    try { fs.unlinkSync(dest); } catch { /* ignore */ }
    return { ok: false, error: "invalid output file" };
  }
  return { ok: true, path: verified.realFile, size: verified.stat.size };
}

function runYtDlp(url, cookiesBrowser) {
  return new Promise((resolve) => {
    if (running >= MAX_RUNNING) {
      resolve({ ok: false, error: "helper busy, retry later" });
      return;
    }
    running++;
    let jobDir = "";
    try {
      jobDir = fs.mkdtempSync(path.join(OUT, ".job-"));
    } catch (e) {
      running = Math.max(0, running - 1);
      resolve({ ok: false, error: "temp dir failed: " + e.message });
      return;
    }

    let settled = false;
    let timedOut = false;
    let timer = null;
    const cleanupJobDir = () => {
      if (jobDir) {
        try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch { /* ignore */ }
        jobDir = "";
      }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      cleanupJobDir();
      running = Math.max(0, running - 1);
      resolve(result);
    };

    const args = buildYtDlpArgs(url, cookiesBrowser, jobDir);
    const t0 = Date.now();
    const p = spawn(YTDLP, args, {
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    activeChildren.add(p);
    const outCol = createLimitedCollector(MAX_CHILD_OUTPUT_BYTES);
    const errCol = createLimitedCollector(MAX_CHILD_OUTPUT_BYTES);

    timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(p);
    }, DOWNLOAD_TIMEOUT_MS);
    if (typeof timer.unref === "function") timer.unref();

    p.stdout.on("data", (d) => outCol.push(d));
    p.stderr.on("data", (d) => errCol.push(d));
    p.on("error", (e) => {
      activeChildren.delete(p);
      finish({ ok: false, error: "yt-dlp failed to start: " + e.message });
    });
    p.on("close", (code) => {
      activeChildren.delete(p);
      if (timedOut) {
        finish({ ok: false, error: "download timed out" });
        return;
      }
      const out = outCol.toString();
      const err = errCol.toString();
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      const fp = lines.length ? lines[lines.length - 1].trim() : "";
      const resolved = fp ? path.resolve(fp) : "";
      if (code === 0 && resolved) {
        const check = isRegularFileInsideDir(resolved, jobDir);
        if (check.ok && check.stat.size > 0 && MEDIA_EXT_RE.test(path.basename(check.realFile))) {
          const moved = moveCompletedFileToOut(check.realFile, OUT);
          if (moved.ok) {
            sweep();
            finish({ ok: true, path: moved.path, ms: Date.now() - t0 });
            return;
          }
          finish({ ok: false, error: moved.error });
          return;
        }
        finish({ ok: false, error: "invalid or unsafe output file" });
        return;
      }
      const msg = (err.trim().split(/\r?\n/).pop() || out.trim().split(/\r?\n/).pop() || ("exit " + code)).slice(0, 300);
      finish({ ok: false, error: msg });
    });
  });
}

function createHelperServer(options) {
  const opts = options || {};
  const port = opts.port != null ? opts.port : DEFAULT_PORT;
  const helperToken = opts.helperToken != null ? String(opts.helperToken) : String(process.env.VL_HELPER_TOKEN || "");
  const allowedOrigins = opts.allowedOrigins != null
    ? opts.allowedOrigins
    : parseAllowedOrigins(process.env.VL_ALLOWED_ORIGINS);
  const cookiesBrowser = resolveCookiesBrowser(
    opts.cookiesBrowser != null ? opts.cookiesBrowser : process.env.VL_COOKIES_BROWSER
  );
  const lookupFn = opts.lookupFn;
  const fetchFn = opts.fetchFn;
  const runDlFn = opts.runDlFn || runYtDlp;

  let statusCache = null; // { status, body, expiresAt }

  return http.createServer((req, res) => {
    const activePort = (res.socket && res.socket.localPort) || port;
    if (!isHostAllowed(req, activePort)) {
      return send(res, 403, { ok: false, error: "forbidden host" });
    }
    if (isCrossSiteFetch(req)) {
      return send(res, 403, { ok: false, error: "cross-site request blocked" });
    }
    if (!extOriginOk(req, allowedOrigins)) {
      return send(res, 403, { ok: false, error: "forbidden origin" });
    }
    let u;
    try {
      u = new URL(req.url, "http://127.0.0.1");
    } catch {
      return send(res, 400, { ok: false, error: "bad url" });
    }

    if (req.method === "GET" && u.pathname === "/status") {
      const now = Date.now();
      if (statusCache && now < statusCache.expiresAt) {
        return send(res, statusCache.status, statusCache.body);
      }
      const p = spawn(YTDLP, ["--version"], { windowsHide: true, timeout: 15000 });
      const vCol = createLimitedCollector(4096);
      p.stdout.on("data", (d) => vCol.push(d));
      p.on("error", () => {
        statusCache = { status: 500, body: { ok: false, error: "yt-dlp not found" }, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
        if (!res.writableEnded) send(res, 500, statusCache.body);
      });
      p.on("close", (code) => {
        if (code === 0) {
          statusCache = { status: 200, body: { ok: true, ytdlp: vCol.toString().trim() }, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
        } else {
          statusCache = { status: 500, body: { ok: false, error: "yt-dlp error" }, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
        }
        if (!res.writableEnded) send(res, statusCache.status, statusCache.body);
      });
      return;
    }

    if (req.method === "GET" && u.pathname.startsWith("/file/")) {
      if (!checkAuth(req, helperToken)) {
        return send(res, 401, { ok: false, error: "unauthorized" });
      }
      let decoded = "";
      try { decoded = decodeURIComponent(u.pathname.slice(6)); } catch {
        return send(res, 400, { ok: false, error: "bad filename" });
      }
      if (!isAllowedMediaFilename(decoded)) {
        return send(res, 403, { ok: false, error: "forbidden filename" });
      }
      const name = path.basename(decoded);
      const fp = path.resolve(OUT, name);
      if (!name || name !== decoded || !fp.startsWith(OUT + path.sep)) {
        return send(res, 403, { ok: false, error: "forbidden path" });
      }
      const check = isRegularFileInsideDir(fp, OUT);
      if (!check.ok) {
        if (check.reason === "not_found") return send(res, 404, { ok: false, error: "not found" });
        return send(res, 403, { ok: false, error: "forbidden path" });
      }
      const ext = path.extname(name).toLowerCase();
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[ext] || "application/octet-stream",
        "Content-Length": check.stat.size,
        "Content-Disposition": formatContentDisposition(name),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
      servingAdd(name);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        servingRelease(name);
      };
      const st = fs.createReadStream(fp);
      st.on("error", () => {
        release();
        try {
          if (!res.headersSent) send(res, 500, { ok: false, error: "read failed" });
          else res.end();
        } catch { /* ignore */ }
      });
      res.on("close", release);
      st.pipe(res);
      return;
    }

    if (req.method === "POST" && u.pathname === "/download") {
      if (!checkAuth(req, helperToken)) {
        return send(res, 401, { ok: false, error: "unauthorized" });
      }
      if (!isJsonContentType(req)) {
        return send(res, 415, { ok: false, error: "content-type must be application/json" });
      }
      const ip = req.socket.remoteAddress || "local";
      if (!checkRateLimit(ip)) {
        return send(res, 429, { ok: false, error: "rate limit exceeded" });
      }

      const chunks = [];
      let totalBytes = 0;
      let tooLarge = false;
      req.on("data", (chunk) => {
        if (tooLarge) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_BODY_BYTES) {
          tooLarge = true;
          chunks.length = 0;
          if (!res.writableEnded) send(res, 413, { ok: false, error: "payload too large" });
          return;
        }
        chunks.push(buf);
      });
      req.on("end", async () => {
        if (tooLarge || res.writableEnded) return;
        sweep();
        const body = Buffer.concat(chunks).toString("utf8");
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          return send(res, 400, { ok: false, error: "bad json" });
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.url !== "string") {
          return send(res, 400, { ok: false, error: "bad url" });
        }
        const urlCheck = await checkRedirectsSafe(parsed.url, { lookupFn, fetchFn });
        if (!urlCheck.ok) {
          return send(res, 400, { ok: false, error: urlCheck.error || "bad url" });
        }
        const targetUrl = urlCheck.url;
        let r = cookiesBrowser
          ? await runDlFn(targetUrl, cookiesBrowser)
          : await runDlFn(targetUrl, "");
        if (!r.ok && cookiesBrowser) {
          r = await runDlFn(targetUrl, "");
        }
        if (!r.ok) return send(res, 200, { ok: false, error: r.error });
        sweep();
        const base = path.basename(r.path);
        return send(res, 200, { ok: true, file: "/file/" + encodeURIComponent(base), filename: base, ms: r.ms });
      });
      return;
    }

    return send(res, 404, { ok: false, error: "not found" });
  });
}

if (require.main === module) {
  const server = createHelperServer();
  const sweepTimer = setInterval(sweep, 30 * 60 * 1000);
  sweepTimer.unref();

  server.listen(DEFAULT_PORT, "127.0.0.1", () => {
    console.log(`VideoLoader helper listening on http://127.0.0.1:${DEFAULT_PORT}`);
  });

  let shuttingDown = false;
  function gracefulShutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(sweepTimer);
    server.close(() => { /* closed */ });
    for (const child of Array.from(activeChildren)) {
      killProcessTree(child);
    }

    const shutdownTimeout = setTimeout(() => {
      process.exit(1);
    }, 30000);

    const checkRunning = () => {
      if (running === 0 && activeChildren.size === 0) {
        clearTimeout(shutdownTimeout);
        process.exit(0);
      } else {
        setTimeout(checkRunning, 250);
      }
    };
    checkRunning();
  }

  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
  process.on("SIGHUP", () => gracefulShutdown("SIGHUP"));

  sweep();
}

module.exports = {
  OUT,
  MAX_CHILD_OUTPUT_BYTES,
  STATUS_CACHE_TTL_MS,
  createHelperServer,
  isHostAllowed,
  extOriginOk,
  isCrossSiteFetch,
  checkAuth,
  isJsonContentType,
  resolveCookiesBrowser,
  buildYtDlpArgs,
  isAllowedMediaFilename,
  isRegularFileInsideDir,
  formatContentDisposition,
  killProcessTree,
  enforceOutQuota,
  sweep,
  isBlockedIp,
  isBlockedHostname,
  isSafeHttpUrl,
  validatePublicUrl,
  checkRedirectsSafe,
};
