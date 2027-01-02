"use strict";
/* Service worker: перехват медиапотоков + скачивание по ссылке. */
// [COMPAT] Firefox MV3 понимает chrome.*; запасной вариант — browser.*.
var chrome = globalThis.chrome || globalThis.browser;
importScripts("parser.js");
const P = globalThis.VideoLoaderParser;

/** tabId -> [{url,label,kind,title,size,at}] */
const detected = new Map();
const MAX_PER_TAB = 30;
const MAX_GLOBAL_DETECTED = 500; // [SEC-FIX] Global limit to prevent memory leaks

function remember(tabId, item) {
  if (tabId == null || tabId < 0) return;
  // [SEC-FIX SEC-02] Отсев на входе: только строки http(s), иначе чужеродный URL из страницы
  // никогда не попадёт в detected/авто/журнал.
  if (!item || typeof item.url !== "string" || !P.isSafeHttpUrl(item.url)) return;
  const list = detected.get(tabId) || [];
  if (list.some((x) => x.url === item.url)) return;
  list.unshift({ ...item, at: Date.now() });
  detected.set(tabId, list.slice(0, MAX_PER_TAB));
  
  // [SEC-FIX] Global limit to prevent memory leaks
  let total = 0;
  for (const list of detected.values()) total += list.length;
  if (total > MAX_GLOBAL_DETECTED) {
    // Remove oldest entries across all tabs
    const allEntries = [];
    for (const [tid, list] of detected.entries()) {
      for (const item of list) {
        allEntries.push({ tabId: tid, item, at: item.at });
      }
    }
    allEntries.sort((a, b) => a.at - b.at);
    const toRemove = total - MAX_GLOBAL_DETECTED;
    for (let i = 0; i < toRemove; i++) {
      const entry = allEntries[i];
      const list = detected.get(entry.tabId);
      if (list) {
        const idx = list.findIndex(x => x.url === entry.item.url);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) detected.delete(entry.tabId);
      }
    }
  }
}

function header(headers, name) {
  const h = (headers || []).find((x) => String(x.name || "").toLowerCase() === name);
  return h ? h.value : "";
}

/* Перехват ответов: видео, HLS, DASH, прямые файлы. */
chrome.webRequest.onResponseStarted.addListener(
  (details) => {
    const url = details.url || "";
    if (/^blob:/i.test(url) || /^data:/i.test(url)) return;
    const ct = header(details.responseHeaders, "content-type");
    const len = header(details.responseHeaders, "content-length");
    const bytes = parseInt(len, 10) || 0;
    const pl = P.isPlaylist(url, ct);
    if (pl) {
      remember(details.tabId, {
        url, kind: "hls", label: pl === "hls" ? "HLS" : "DASH",
        size: P.humanSize(len), bytes, title: "",
      });
      return;
    }
    if (/^video\//i.test(ct) || P.isDirectMedia(url) || /videoplayback/i.test(url)) {
      remember(details.tabId, {
        url, kind: "file",
        label: /webm/i.test(ct + url) ? "WEBM" : "MP4",
        size: P.humanSize(len), bytes, title: "",
      });
    }
    // [AUDIO] Музыка (VK и др.): audio/* и прямые аудиофайлы ловим так же.
    if (/^audio\//i.test(ct) || P.isDirectAudio(url)) {
      remember(details.tabId, {
        url, kind: "file", label: "MP3",
        size: P.humanSize(len), bytes, title: "",
      });
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.tabs.onRemoved.addListener((tabId) => {
  detected.delete(tabId);
  autoState.delete(tabId);
  const tid = autoCaptureTimers.get(tabId);
  if (tid) clearTimeout(tid);
  autoCaptureTimers.delete(tabId);
});

/* --- Авто-скачивание: само сохраняет цельный файл, когда видео пошло --- */
const autoState = new Map(); // tabId -> {status, at, label}
const autoCaptureTimers = new Map(); // tabId -> timerId
const AUTO_MIN_INTERVAL = 60_000; // не чаще раза в минуту на вкладку

async function autoPref() {
  const { autoDownload = false } = await chrome.storage.local.get("autoDownload");
  return autoDownload === true;
}

function autoBlocked(tabId) {
  const s = autoState.get(tabId);
  if (!s) return false;
  if (s.status === "done" && Date.now() - s.at < AUTO_MIN_INTERVAL) return true;
  return false;
}

/** Попытка авто-сохранения: только цельный файл, мелочь и эфиры пропускаем. */
async function autoCapture(tabId) {
  if (tabId == null || tabId < 0) return;
  if (active) return; // пользователь что-то делает руками — не мешаем
  if (autoBlocked(tabId)) return;
  const s = autoState.get(tabId) || {};
  if (s.busy) return;
  autoState.set(tabId, { ...s, busy: true, status: "wait", at: s.at || Date.now() });

  try {
    const dur = s.duration || 0;
    if (dur === Infinity) {
      autoState.set(tabId, { status: "wait", at: Date.now(), label: "LIVE" });
      return;
    }
    if (dur > 0 && dur < 3) {
      autoState.set(tabId, { status: "wait", at: Date.now(), label: "SHORT" });
      return;
    }
    const found = await probeTab(tabId);
    if (found.kind !== "playable") {
      autoState.set(tabId, { status: "wait", at: Date.now(), label: "WAIT" });
      return;
    }
    const items = detected.get(tabId) || [];
    // Мелочь <256 КБ (анимации, звуки интерфейса) — пропускаем
    const big = found.urls.filter((u) => {
      const it = items.find((x) => x.url === u);
      const b = it ? it.bytes || 0 : 0;
      return b === 0 || b >= 256 * 1024;
    });
    if (!big.length) {
      autoState.set(tabId, { status: "wait", at: Date.now(), label: "SMALL" });
      return;
    }
    const best = items.find((x) => big.includes(x.url));
    if (best) {
      const prevTimer = autoCaptureTimers.get(tabId);
      if (prevTimer) clearTimeout(prevTimer);
      const timerId = setTimeout(() => {
        autoState.set(tabId, { status: "wait", at: Date.now(), label: "TIMEOUT" });
        autoCaptureTimers.delete(tabId);
      }, 5 * 60 * 1000);
      autoCaptureTimers.set(tabId, timerId);

      try {
        await runOp("auto", "AUTO", async () => {
          await doDownload(best.url, best.title || "");
        });
        autoState.set(tabId, { status: "done", at: Date.now(), label: "SAVED" });
      } catch {
        autoState.set(tabId, { status: "wait", at: Date.now(), label: "ERROR" });
      } finally {
        clearTimeout(autoCaptureTimers.get(tabId));
        autoCaptureTimers.delete(tabId);
      }
    } else {
      autoState.set(tabId, { status: "wait", at: Date.now(), label: "WAIT" });
    }
  } catch {
    autoState.set(tabId, { status: "wait", at: Date.now(), label: "ERROR" });
  }
}

/** Что в сети на вкладке: есть ли цельный MP4 (ftyp). */
async function probeTab(tabId) {
  const items = (detected.get(tabId) || []).filter((x) => x.kind === "file" || x.kind === "page").slice(0, 12);
  if (!items.length) return { kind: "none", urls: [] };
  const results = await Promise.all(items.map(async (f) => ({ f, p: await probeOne(f.url) })));
  const playable = results.filter((r) => r.p === "playable").map((r) => r.f.url);
  if (playable.length) return { kind: "playable", urls: playable };
  if (results.some((r) => r.p === "fragment")) return { kind: "fragment", urls: [] };
  return { kind: "none", urls: [] };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function getDownloadPrefs() {
  try {
    const res = await chrome.storage.local.get(["vl-dl-folder", "vl-save-as"]);
    const saveAs = !!(res && res["vl-save-as"]);
    return {
      folder: saveAs ? P.sanitizeSubfolder(res && typeof res["vl-dl-folder"] === "string" ? res["vl-dl-folder"] : "") : "",
      saveAs,
    };
  } catch {
    return { folder: "", saveAs: false };
  }
}

const GITHUB_RELEASES_API = "https://api.github.com/repos/askoreebipiatnica-cyber/VideoLoader/releases/latest";
const GITHUB_RELEASES_PAGE = "https://github.com/askoreebipiatnica-cyber/VideoLoader/releases";

async function checkGithubUpdate() {
  const current =
    (chrome.runtime && typeof chrome.runtime.getManifest === "function" && chrome.runtime.getManifest().version) ||
    "5.0.0";
  try {
    const r = await fetchWithTimeout(
      GITHUB_RELEASES_API,
      {
        headers: { Accept: "application/vnd.github+json" },
        credentials: "omit",
        referrerPolicy: "no-referrer",
      },
      10000
    );
    if (r.status === 404) {
      return { ok: true, current, latest: current, hasUpdate: false, url: GITHUB_RELEASES_PAGE };
    }
    if (!r.ok) return { ok: false, current, error: "HTTP " + r.status };
    const j = await r.json();
    const rawTag = (j && typeof j.tag_name === "string" ? j.tag_name : "").trim();
    const latest = rawTag.replace(/^v/i, "") || current;
    const rawUrl = j && typeof j.html_url === "string" ? j.html_url : "";
    const url = rawUrl.startsWith("https://github.com/askoreebipiatnica-cyber/VideoLoader/")
      ? rawUrl
      : GITHUB_RELEASES_PAGE;
    const hasUpdate = P.compareVersions(latest, current) > 0;
    return { ok: true, current, latest, hasUpdate, url };
  } catch (e) {
    return { ok: false, current, error: String((e && e.message) || e) };
  }
}

function isInstagramHost(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === "instagram.com" || h.endsWith(".instagram.com");
  } catch {
    return false;
  }
}

function isTrustedHelperFileUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  try {
    const u = new URL(rawUrl);
    if (u.origin !== HELPER) return false;
    if (u.search || u.hash || u.username || u.password) return false;
    if (!/^\/file\/[^/\\]+$/.test(u.pathname)) return false;
    const dec = decodeURIComponent(u.pathname);
    return !dec.includes("..") && !dec.includes("\\");
  } catch {
    return false;
  }
}

async function doDownload(url, title, extHint) {
  // [SEC-FIX SEC-02] Финальный шлюз: качаем только публичный http(s) либо проверенный /file/ локального помощника.
  if (!P.isSafeHttpUrl(url) && !isTrustedHelperFileUrl(url)) throw new Error("bad url scheme");
  // [SEC-FIX SEC-03] title обязан быть строкой, иначе safeFilename получит мусор.
  const safeTitle = typeof title === "string" ? title : "";
  let host = "video";
  try { host = new URL(url).hostname.replace(/^www\./, "").split(".")[0] || host; } catch { /* keep */ }
  // Человеческое имя: заголовок страницы, иначе host+дата. Хэш из CDN-ссылки не тащим.
  const defExt = extHint || ".mp4";
  let filename;
  if (safeTitle && safeTitle.length > 2 && safeTitle.length < 80) {
    filename = P.safeFilename(safeTitle, defExt);
  } else {
    filename = P.safeFilename(`${host}-${stamp()}`, defExt);
  }
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").pop() || "";
    const m = last.match(/\.(mp4|webm|mov|ogv|mp3|m4a|m4b|ogg|oga|opus|wav|flac|aac)$/i);
    if (m) filename = filename.replace(/\.[a-z0-9]{2,5}$/i, "") + m[0].toLowerCase();
  } catch { /* fallback уже есть */ }
  const prefs = await getDownloadPrefs();
  const hasManualFolder = !!(prefs.saveAs && prefs.folder);
  const targetPath = hasManualFolder ? `${prefs.folder}/${filename}` : filename;
  const id = await chrome.downloads.download({
    url,
    filename: targetPath,
    conflictAction: "uniquify",
    saveAs: !!(prefs.saveAs && !prefs.folder),
  });
  trackDownload(id, filename);
  await saveHist({ filename, url, at: Date.now(), downloadId: id, state: "started" });
  return { ok: true, filename, id };
}

async function headContentType(url, signal) {
  try {
    const r = await fetchWithTimeout(url, { method: "HEAD", credentials: "omit" }, 10000, signal);
    return r.headers.get("content-type") || "";
  } catch (e) {
    if (signal && signal.aborted) throw signal.reason;
    return "";
  }
}

/** fetch с таймаутом: зависшие запросы (Instagram любит молчать) не вешают кнопку.
 *  extSignal — внешняя отмена (кнопка СТОП / новая операция).
 *  Проверяет финальный response.url через P.isSafeHttpUrl (защита от редиректа на приватные IP). */
async function fetchWithTimeout(url, opts, ms, extSignal, allowLocalHelper) {
  if (!allowLocalHelper && !P.isSafeHttpUrl(url)) {
    throw new Error("blocked url");
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new Error("timeout")), ms || 15000);
  const onAbort = () => ctrl.abort(extSignal.reason);
  if (extSignal) {
    if (extSignal.aborted) { clearTimeout(t); throw extSignal.reason; }
    extSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const r = await fetch(url, { ...(opts || {}), signal: ctrl.signal });
    if (!allowLocalHelper && r && typeof r.url === "string" && r.url.length > 0 && !P.isSafeHttpUrl(r.url)) {
      try { if (r.body && typeof r.body.cancel === "function") await r.body.cancel(); } catch { /* ignore */ }
      throw new Error("blocked redirect url");
    }
    return r;
  } finally {
    clearTimeout(t);
    if (extSignal) extSignal.removeEventListener("abort", onAbort);
  }
}

/* Активная операция: переживает закрытие popup (живёт в service worker),
 * остановить можно только кнопкой СТОП. */
let active = null; // {kind,label,ctrl,downloadId}

function isCancel(e) {
  return e && (e.name === "AbortError" || /cancelled/i.test(e.message || ""));
}

/** Запуск fetch-операции: предыдущая fetch-фаза гасится, закачки браузера не трогаем. */
async function runOp(kind, label, fn) {
  if (active && active.ctrl) {
    try { active.ctrl.abort(new Error("superseded")); } catch { /* ignore */ }
  }
  const ctrl = new AbortController();
  active = { kind, label, ctrl, downloadId: 0 };
  try {
    return await fn(ctrl.signal);
  } catch (e) {
    if (isCancel(e)) return { ok: false, cancelled: true, error: "Остановлено." };
    throw e;
  } finally {
    if (active && active.ctrl === ctrl && !active.downloadId) active = null;
  }
}

async function persistActiveDownload(id, filename) {
  try {
    await chrome.storage.local.set({ "vl-active-dl": id ? { id, filename: filename || "" } : null });
  } catch { /* ignore */ }
}

function trackDownload(id, label) {
  if (active) { active.downloadId = id; active.ctrl = null; active.label = label; active.filename = label; }
  else active = { kind: "download", label, filename: label, ctrl: null, downloadId: id };
  persistActiveDownload(id, label).catch(() => {});
}

async function findDownloadItem(id) {
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
  if (!chrome.downloads || typeof chrome.downloads.search !== "function") return null;
  try {
    const rows = await chrome.downloads.search({ id });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch {
    return null;
  }
}

async function queryDownloadProgress() {
  if (!chrome.downloads || typeof chrome.downloads.search !== "function") return null;
  let targetId = active && active.downloadId ? active.downloadId : 0;
  let fallbackName = active && active.filename ? active.filename : "";
  if (!targetId) {
    try {
      const { "vl-active-dl": saved } = await chrome.storage.local.get("vl-active-dl");
      if (saved && typeof saved.id === "number" && Number.isInteger(saved.id) && saved.id > 0) {
        targetId = saved.id;
        fallbackName = saved.filename || "";
      }
    } catch { /* ignore */ }
  }
  if (!targetId) return null;
  try {
    const item = await findDownloadItem(targetId);
    if (!item) {
      if (active && active.downloadId === targetId) active = null;
      persistActiveDownload(0, "").catch(() => {});
      return null;
    }
    if (item.state === "in_progress") {
      const received = Number(item.bytesReceived) || 0;
      const total = Number(item.totalBytes) || 0;
      const percent = total > 0 ? Math.min(99, Math.max(0, Math.round((received / total) * 100))) : null;
      let etaSec = null;
      if (item.estimatedEndTime) {
        const ms = Date.parse(item.estimatedEndTime) - Date.now();
        if (Number.isFinite(ms) && ms > 0) etaSec = Math.max(1, Math.ceil(ms / 1000));
      }
      const fname = item.filename ? item.filename.split(/[\\/]/).pop() : fallbackName;
      if (!active) active = { kind: "download", label: fname || "DOWNLOAD", filename: fname, ctrl: null, downloadId: targetId };
      return { id: targetId, filename: fname, bytesReceived: received, totalBytes: total, percent, etaSec };
    }
    // Completed or interrupted while SW slept
    if (item.state === "complete") {
      const fname = item.filename ? item.filename.split(/[\\/]/).pop() : fallbackName;
      lastDl = { ok: true, filename: fname, totalBytes: Number(item.fileSize || item.totalBytes) || 0, at: Date.now() };
      markHist(targetId, { state: "done" }).catch(() => {});
    } else if (item.state === "interrupted") {
      lastDl = { ok: false, error: item.error || "interrupted", at: Date.now() };
      markHist(targetId, { state: "failed" }).catch(() => {});
    }
    if (active && active.downloadId === targetId) active = null;
    persistActiveDownload(0, "").catch(() => {});
  } catch { /* ignore */ }
  return null;
}

let lastDl = null; // {ok, filename?, totalBytes?, error?, at} — итог последней закачки для popup

let histCache = null;
async function getHist() {
  if (histCache) return histCache;
  try {
    const { "vl-history": h } = await chrome.storage.local.get("vl-history");
    histCache = Array.isArray(h) ? h : [];
  } catch { histCache = []; }
  return histCache;
}
async function saveHist(entry) {
  const list = await getHist();
  histCache = P.pushHistory(list, entry);
  try { await chrome.storage.local.set({ "vl-history": histCache }); } catch { /* ignore */ }
}
async function markHist(id, patch) {
  const list = await getHist();
  const i = list.findIndex((x) => x && x.downloadId === id);
  if (i >= 0) {
    histCache = list.slice();
    histCache[i] = { ...histCache[i], ...patch };
    try { await chrome.storage.local.set({ "vl-history": histCache }); } catch { /* ignore */ }
  }
}

chrome.downloads.onChanged.addListener((d) => {
  if (!d || !d.state || d.state.current === "in_progress") return;
  const isTracked = active && d.id === active.downloadId;
  if (d.state.current === "complete") {
    if (isTracked) lastDl = { ok: true, filename: active.filename || active.label, at: Date.now() };
    markHist(d.id, { state: "done" }).catch(() => {});
  } else {
    if (isTracked) lastDl = { ok: false, error: (d.error && d.error.current) || "interrupted", at: Date.now() };
    markHist(d.id, { state: "failed" }).catch(() => {});
  }
  if (isTracked) {
    active = null;
    persistActiveDownload(0, "").catch(() => {});
  }
});

async function cancelActive() {
  let a = active;
  if (!a) {
    try {
      const { "vl-active-dl": saved } = await chrome.storage.local.get("vl-active-dl");
      if (saved && typeof saved.id === "number") a = { downloadId: saved.id };
    } catch { /* ignore */ }
  }
  if (!a) return { ok: false, error: "Нечего останавливать." };
  if (a.ctrl) {
    try { a.ctrl.abort(new Error("cancelled")); } catch { /* ignore */ }
  }
  if (typeof a.downloadId === "number" && Number.isInteger(a.downloadId) && a.downloadId > 0) {
    const item = await findDownloadItem(a.downloadId);
    if (item) {
      if (item.state === "in_progress") {
        try { await chrome.downloads.cancel(a.downloadId); } catch { /* ignore */ }
      }
      try { await chrome.downloads.erase({ id: a.downloadId }); } catch { /* ignore */ }
    }
    markHist(a.downloadId, { state: "failed" }).catch(() => {});
  }
  active = null;
  persistActiveDownload(0, "").catch(() => {});
  return { ok: true };
}

/** Проверка начала файла: цельное видео или фрагмент/инит.
 *  [SEC-FIX SEC-09] Читаем только первые 64 КБ через reader + cancel: сервер, игнорирующий
 *  Range и отдающий тело целиком, иначе положил бы service worker в OOM. */
async function probeOne(url, signal) {
  // [SEC-FIX SEC-02] Не ходим fetch за пределы http(s).
  if (!P.isSafeHttpUrl(url)) return "unknown";
  try {
    const r = await fetchWithTimeout(url, { headers: { Range: "bytes=0-65535" }, credentials: "omit" }, 10000, signal);
    if (!r.ok && r.status !== 206) return "unknown";
    const ct = String(r.headers.get("content-type") || "").toLowerCase();
    let total = 0;
    const cr = String(r.headers.get("content-range") || "");
    const m = cr.match(/\/(\d+)\s*$/);
    if (m) total = parseInt(m[1], 10) || 0;
    let buf;
    if (r.body && typeof r.body.getReader === "function") {
      const reader = r.body.getReader();
      try {
        const chunks = [];
        let len = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (value && value.length && len < 65536) { chunks.push(value); len += value.length; }
          if (done || len >= 65536) break;
        }
        buf = new Uint8Array(Math.min(len, 65536));
        let off = 0;
        for (const c of chunks) {
          const n = Math.min(c.length, 65536 - off);
          buf.set(c.subarray ? c.subarray(0, n) : c.slice(0, n), off);
          off += n;
          if (off >= 65536) break;
        }
      } finally {
        try { await reader.cancel(); } catch { /* ignore */ }
      }
    } else {
      buf = new Uint8Array(await r.arrayBuffer()).slice(0, 65536);
    }
    if (!buf.length) return "unknown";
    if (/webm|matroska/.test(ct)) return P.hasEbmlHead(buf) ? "playable" : "fragment";
    // [AUDIO] Аудио проверяем своим заголовком — в т.ч. когда сервер врёт с Content-Type.
    if (/^audio\//i.test(ct) || P.isDirectAudio(url)) {
      return P.hasAudioHead(buf) ? "playable" : "fragment";
    }
    if (/video\//.test(ct) || !ct || /mp4|quicktime|octet-stream/.test(ct)) {
      return P.checkMp4Head(buf, total) ? "playable" : "fragment";
    }
    return "unknown";
  } catch (e) {
    if (signal && signal.aborted) throw signal.reason;
    return "unknown";
  }
}

/** Запасной вариант: если для вкладки уже пойман цельный поток — скачать его.
 *  Фрагменты DASH молча пропускаем (проверяем первые байты, максимум 3 кандидата). */
async function tryCaught(tabId, signal) {
  if (active) active.label = "CHECK_CAUGHT";
  const list = (tabId != null && detected.get(tabId)) || [];
  const cands = [
    ...list.filter((x) => x.kind === "file" && x.label === "MP4"),
    ...list.filter((x) => !(x.kind === "file" && x.label === "MP4")),
  ].slice(0, 6);
  let sawFragment = false, checked = 0;
  for (const c of cands) {
    if (signal) signal.throwIfAborted();
    if (checked >= 3) break;
    checked++;
    const probe = await probeOne(c.url, signal);
    // [SEC-FIX] Качаем только проверенное цельное. "unknown" (гифки, картинки,
    // страницы) — пропускаем, а не тащим как раньше.
    if (probe !== "playable") { if (probe === "fragment") sawFragment = true; continue; }
    const dl = await doDownload(c.url, c.title || "", undefined);
    return { ...dl, note: "caught" };
  }
  if (sawFragment) return { ok: false, code: "NOFILE" };
  return null;
}

/** Кандидаты из открытой вкладки: DOM уже залогинен, там есть то, чего нет фоновым запросом.
 *  Если вкладка открыта давно (скрипт туда не вшит после обновления) — вшиваем сами. */
async function askTab(tabId, signal) {
  if (tabId == null || tabId < 0) return [];
  const collect = async () => {
    const r = await chrome.tabs.sendMessage(tabId, { type: "GET_INLINE_CANDIDATES" });
    // [SEC-FIX SEC-03] Принимаем только массив строк; схемы режет remember().
    const c = (r && r.cands) || [];
    return Array.isArray(c) ? c.filter((u) => typeof u === "string").slice(0, 30) : [];
  };
  let cands;
  try {
    cands = await collect();
  } catch (e) {
    try {
      if (signal) signal.throwIfAborted();
      if (!chrome.scripting || !chrome.scripting.executeScript) return [];
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      cands = await collect();
    } catch { return []; }
  }
  for (const u of cands.slice(0, 20)) {
    // [SEC-FIX] В захват — только похожее на медиа (гифки/картинки мимо).
    if (typeof u !== "string" || !P.isMediaish(u)) continue;
    const pl = P.isPlaylist(u, "");
    remember(tabId, {
      url: u, kind: pl ? "hls" : "page",
      label: pl ? "HLS" : "PAGE",
      title: "", size: "", bytes: 0,
    });
  }
  return cands;
}

/** Локальный помощник (yt-dlp): то, что умеют сайты-качалки, но на твоей машине. */
const HELPER = "http://127.0.0.1:8765";
let helperCache = { at: 0, up: false };

async function helperUp() {
  if (Date.now() - helperCache.at < 30_000) return helperCache.up;
  try {
    const r = await fetchWithTimeout(HELPER + "/status", { credentials: "omit" }, 3000, null, true);
    helperCache = { at: Date.now(), up: r.ok };
  } catch {
    helperCache = { at: Date.now(), up: false };
  }
  return helperCache.up;
}

async function helperDownload(url, signal) {
  const headers = { "Content-Type": "application/json" };
  try {
    const { "vl-helper-token": tok } = await chrome.storage.local.get("vl-helper-token");
    if (typeof tok === "string" && tok.trim()) headers.Authorization = "Bearer " + tok.trim();
  } catch { /* ignore */ }
  const r = await fetchWithTimeout(
    HELPER + "/download",
    { method: "POST", credentials: "omit", headers, body: JSON.stringify({ url }) },
    240000, signal, true
  );
  const j = await r.json();
  if (!j || !j.ok || typeof j.file !== "string" || !/^\/file\/[^/\\]+$/.test(j.file) || j.file.includes("..")) {
    throw new Error((j && j.error) || "helper failed");
  }
  if (active) active.label = "DOWNLOAD";
  const dl = await doDownload(HELPER + j.file, j.filename || "");
  return { ...dl, note: "helper" };
}

/** Instagram API как у yt-dlp: info endpoint (вход) -> GraphQL Polaris (гость).
 *  Отдаёт цельные video_versions даже когда страница login-walled. */
const IG_APP_ID = "936619743392459";
function igHeaders(extra) {
  return {
    "X-IG-App-ID": IG_APP_ID,
    "X-ASBD-ID": "359341",
    "X-IG-WWW-Claim": "0",
    "Origin": "https://www.instagram.com",
    "Accept": "*/*",
    ...(extra || {}),
  };
}

async function igApiDownload(shortcode, pageUrl, signal) {
  const pk = P.shortcodeToPk(shortcode);
  if (!pk) return null;
  const tryUrls = async (urls) => {
    for (const u of (urls || []).slice(0, 3)) {
      if (signal) signal.throwIfAborted();
      if ((await probeOne(u, signal)) === "playable") {
        const dl = await doDownload(u, "");
        return { ...dl, note: "api" };
      }
    }
    return null;
  };
  // 1. Залогиненный info endpoint
  try {
    const r = await fetchWithTimeout(
      `https://www.instagram.com/api/v1/media/${pk}/info/`,
      { credentials: "include", headers: igHeaders({ Referer: pageUrl }) },
      20000, signal
    );
    const hit = await tryUrls(P.extractVideoVersions(await r.json()));
    if (hit) return hit;
  } catch (e) {
    if (signal && signal.aborted) throw signal.reason;
  }
  // 2. Гостевой GraphQL
  try {
    const home = await (
      await fetchWithTimeout("https://www.instagram.com/", { credentials: "omit", headers: igHeaders() }, 20000, signal)
    ).text();
    const lsd = P.extractLsdToken(home);
    const body = new URLSearchParams({
      lsd: lsd || "",
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: "PolarisLoggedOutDesktopWWWPostRootContentQuery",
      server_timestamps: "true",
      variables: JSON.stringify({ media_id: pk }),
      doc_id: "27130156389949648",
    });
    const r = await fetchWithTimeout(
      "https://www.instagram.com/api/graphql",
      {
        method: "POST",
        credentials: "omit",
        headers: igHeaders({
          "X-FB-Friendly-Name": "PolarisLoggedOutDesktopWWWPostRootContentQuery",
          "X-FB-LSD": lsd || "",
          "X-Requested-With": "XMLHttpRequest",
          "Content-Type": "application/x-www-form-urlencoded",
          Referer: pageUrl,
        }),
        body: body.toString(),
      },
      25000, signal
    );
    const hit = await tryUrls(P.extractVideoVersions(await r.json()));
    if (hit) return hit;
  } catch (e) {
    if (signal && signal.aborted) throw signal.reason;
  }
  return null;
}

/** Вкладка с нужной страницей: ссылка вставлена из другого места, а трек открыт рядом.
 *  Ищем таб по хосту (+ shortcode для IG), спрашиваем его вместо активного. */
async function findTabForUrl(url) {
  try {
    let host = "";
    try { host = new URL(url).hostname.replace(/^(www|m|mobile)\./i, ""); } catch { return null; }
    if (!host) return null;
    const short = P.instagramShortcode(url) || "";
    const tabs = await chrome.tabs.query({});
    for (const t of tabs || []) {
      if (!t || typeof t.url !== "string") continue;
      let th = "";
      try { th = new URL(t.url).hostname.replace(/^(www|m|mobile)\./i, ""); } catch { continue; }
      if (th !== host && !th.endsWith("." + host) && !host.endsWith("." + th)) continue;
      if (short && !t.url.includes(short)) continue;
      if (typeof t.id === "number") return t.id;
    }
  } catch { /* нет доступа к вкладкам — дальше как было */ }
  return null;
}

/** Вставленная ссылка -> помощник -> прямой файл / вкладка / og:video / video_url / TikTok / YouTube. */
async function resolveDownload(raw, tabId, signal) {
  const stage = (s) => { if (active) active.label = s; };
  const url = P.normalizeInput(raw);
  // [i18n] Тексты ошибок живут в _locales; фон отдаёт коды, popup переводит.
  if (!url) return { ok: false, code: "BAD_URL" };
  if (P.isPlaylist(url, "")) return { ok: false, code: "PLAYLIST" };

  // Сначала помощник (yt-dlp локально): умеет то же, что сайты-качалки
  let helperError = "";
  if (await helperUp()) {
    stage("DOWNLOAD");
    try {
      return await helperDownload(url, signal);
    } catch (e) {
      if (signal && signal.aborted) throw signal.reason;
      helperError = String((e && e.message) || e);
      // помощник не справился — идём по встроенной цепочке
    }
  }
  const helperFail = () => ({ ok: false, code: "HELPER_FAIL", detail: helperError });
  // Вкладка с этой страницей (трек может быть открыт рядом, а не активен).
  const pageTab = (await findTabForUrl(url)) ?? tabId;

  stage("OPEN_LINK");
  const ct = await headContentType(url, signal);
  // [AUDIO] Прямые аудиофайлы идут тем же путём, что видео.
  const isAudio = /^audio\//i.test(ct) || P.isDirectAudio(url);
  if (/^video\//i.test(ct) || isAudio || (P.isDirectMedia(url) && !P.isPlaylist(url, ct))) {
    stage("DOWNLOAD");
    if ((await probeOne(url, signal)) === "fragment") {
      return { ok: false, code: "NOFILE" };
    }
    const dl = await doDownload(url, "", P.extByContentType(ct));
    return { ...dl, note: "direct" };
  }
  if (P.isPlaylist(url, ct)) return { ok: false, code: "PLAYLIST" };

  stage("OPEN_PAGE");
  let html = "";
  try {
    const pageCreds = isInstagramHost(url) ? "include" : "omit";
    const r = await fetchWithTimeout(url, { credentials: pageCreds }, 25000, signal);
    const t = await r.text();
    html = t.slice(0, 2_000_000);
  } catch (e) {
    if (signal && signal.aborted) throw signal.reason;
    // Фоновая загрузка не прошла — спрашиваем вкладку со страницей (там вход уже есть)
    stage("ASK_TAB");
    const tabUrls = await askTab(pageTab, signal);
    for (const u of tabUrls.slice(0, 5)) {
      if (signal) signal.throwIfAborted();
      if ((await probeOne(u, signal)) === "playable") {
        stage("DOWNLOAD");
        const dl = await doDownload(u, "");
        return { ...dl, note: "tab" };
      }
    }
    const caught = await tryCaught(pageTab ?? tabId, signal);
    if (caught) return caught;
    return { ok: false, code: "SITE_TIMEOUT" };
  }

  stage("FIND_URL");
  const og = P.extractFromHtml(html, url);
  let sawFragment = false;
  if (og.length) {
    if ((await probeOne(og[0], signal)) !== "fragment") {
      stage("DOWNLOAD");
      const dl = await doDownload(og[0], "");
      return { ...dl, note: "og:video" };
    }
    sawFragment = true;
  }
  // Цельный файл из встроенного JSON страницы (video_url) — то же берут сайты-качалки
  const inline = P.extractInlineVideoUrls(html, url);
  for (const u of inline.slice(0, 3)) {
    if (signal) signal.throwIfAborted();
    if ((await probeOne(u, signal)) === "playable") {
      stage("DOWNLOAD");
      const dl = await doDownload(u, "");
      return { ...dl, note: "page" };
    }
    sawFragment = true;
  }
  // Аудио из JSON страницы (audio_url, Suno): mp3 или настоящий wav как есть, без апскейла
  const au = P.extractAudioUrls(html, url);
  for (const u of au.slice(0, 3)) {
    if (signal) signal.throwIfAborted();
    if ((await probeOne(u, signal)) === "playable") {
      stage("DOWNLOAD");
      const dl = await doDownload(u, "");
      return { ...dl, note: "audio" };
    }
    sawFragment = true;
  }
  const noFile = () => ({ ok: false, code: "NOFILE" });
  // Instagram API (info + GraphQL Polaris): цельные video_versions
  const sc = P.instagramShortcode(url);
  if (sc) {
    stage("CHECK_API");
    const hit = await igApiDownload(sc, url, signal);
    if (hit) return hit;
  }
  // TikTok: playAddr из JSON страницы (как save-сервисы парсят разметку)
  if (/tiktok\.com\//i.test(url)) {
    stage("CHECK_TT");
    const tt = P.extractTikTok(html);
    if (tt.length && (await probeOne(tt[0], signal)) !== "fragment") {
      stage("DOWNLOAD");
      const dl = await doDownload(tt[0], "");
      return { ...dl, note: "tiktok" };
    }
  }
  // Instagram: embed-страница часто отдаёт og:video без входа
  const emb = P.embedUrl(url);
  if (emb) {
    stage("CHECK_EMBED");
    try {
      const r = await fetchWithTimeout(emb, { credentials: "omit" }, 20000, signal);
      const eh = (await r.text()).slice(0, 2_000_000);
      const og2 = P.extractFromHtml(eh, emb);
      if (og2.length && (await probeOne(og2[0], signal)) !== "fragment") {
        stage("DOWNLOAD");
        const dl = await doDownload(og2[0], "");
        return { ...dl, note: "embed" };
      }
    } catch (e) {
      if (signal && signal.aborted) throw signal.reason;
    }
  }
  if (/youtube\.com\/watch|youtu\.be\//i.test(url)) {
    stage("CHECK_YT");
    const yt = P.extractYouTube(html);
    if (yt.length) {
      stage("DOWNLOAD");
      const dl = await doDownload(yt[0], "");
      return { ...dl, note: "youtube" };
    }
  }
  // Последний шанс: спросить вкладку с этой страницей (может быть неактивной)
  stage("ASK_TAB");
  const tabUrls = await askTab(pageTab, signal);
  for (const u of tabUrls.slice(0, 5)) {
    if (signal) signal.throwIfAborted();
    if ((await probeOne(u, signal)) === "playable") {
      stage("DOWNLOAD");
      const dl = await doDownload(u, "");
      return { ...dl, note: "tab" };
    }
  }
  const caught = await tryCaught(pageTab ?? tabId, signal);
  if (caught) return caught;
  if (helperError) return helperFail();
  return sawFragment ? noFile() : { ok: false, needPlayback: true };
}

/** [SEC-FIX SEC-01/SEC-03] Строгая валидация входящих сообщений:
 *  чужое расширение (sender.id) отрезаем сразу, поля проверяем по типам. */
function validTabId(v, sender) {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v;
  const t = sender && sender.tab && sender.tab.id;
  return typeof t === "number" ? t : null;
}
function validStr(v, max) {
  if (typeof v !== "string") return "";
  return v.length > max ? v.slice(0, max) : v;
}

const PRIVILEGED_MESSAGES = new Set([
  "SET_SETTINGS",
  "CLEAR_HIST",
  "DEL_FILE",
  "SHOW",
  "SET_AUTO",
  "CHECK_UPDATE",
  "RESOLVE_DOWNLOAD",
  "DOWNLOAD",
  "CANCEL",
]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    // [SEC-FIX SEC-01/VL-17] Строго принимаем сообщения только от своего расширения (sender.id обязан совпадать).
    if (!sender || sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: "forbidden sender" });
      return;
    }
    if (!msg || typeof msg.type !== "string") return sendResponse(null);
    // [SEC-FIX VL-10] Привилегированные команды разрешены только из страниц расширения (popup), не из content scripts.
    if (PRIVILEGED_MESSAGES.has(msg.type) && sender.tab != null) {
      sendResponse({ ok: false, error: "forbidden sender" });
      return;
    }
    if (msg.type === "GET_DETECTED") {
      const tabId = validTabId(msg.tabId, sender);
      sendResponse(tabId == null ? [] : detected.get(tabId) || []);
    } else if (msg.type === "ADD_PAGE_VIDEOS") {
      // [SEC-FIX SEC-03] Элементы из DOM страницы: строгие типы, URL только http(s), длины режем.
      const items = Array.isArray(msg.items) ? msg.items : [];
      const tabId = validTabId(msg.tabId, sender);
      const title = validStr(msg.pageTitle, 200);
      for (const v of items) {
        if (!v || typeof v.url !== "string" || !P.isSafeHttpUrl(v.url)) continue;
        const pl = P.isPlaylist(v.url, "");
        remember(tabId, {
          url: v.url, kind: pl ? "hls" : "page",
          label: pl ? "HLS" : "PAGE",
          title: typeof v.title === "string" ? v.title.slice(0, 200) : title, size: "",
        });
      }
      sendResponse({ ok: true });
    } else if (msg.type === "DOWNLOAD") {
      try {
        // [SEC-FIX SEC-02/SEC-03] doDownload сам отклонит не-http(s); title режем.
        if (typeof msg.url !== "string") throw new Error("bad url");
        const probe = await probeOne(msg.url, null);
        if (probe === "fragment") {
          sendResponse({ ok: false, code: "NOFILE" });
        } else sendResponse(await doDownload(msg.url, msg.title || ""));
      }
      catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "RESOLVE_DOWNLOAD") {
      try {
        // [SEC-FIX SEC-03] url обязан быть строкой; tabId валидируем внутри resolveDownload через askTab.
        if (typeof msg.url !== "string") throw new Error("bad url");
        const tabId = validTabId(msg.tabId, sender);
        sendResponse(await runOp("fetch", "FETCH", (sig) => resolveDownload(msg.url, tabId, sig)));
      }
      catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "CANCEL") {
      try { sendResponse(await cancelActive()); }
      catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "VIDEO_PLAYING") {
      try {
        const tabId = validTabId(msg.tabId, sender);
        const title = validStr(msg.pageTitle, 200);
        // [SEC-FIX SEC-03] Кандидаты из страницы: только массив строк; remember() дополнительно режет схемы.
        const cands = Array.isArray(msg.cands) ? msg.cands.filter((u) => typeof u === "string").slice(0, 20) : [];
        if (tabId != null) {
          if (title) {
            const list = detected.get(tabId) || [];
            list.forEach((x) => { if (!x.title) x.title = title; });
            detected.set(tabId, list);
          }
          for (const u of cands) {
            // [SEC-FIX] Только медиа: гифки/картинки из ресурсов страницы мимо.
            if (!P.isSafeHttpUrl(u) || !P.isMediaish(u)) continue;
            const pl = P.isPlaylist(u, "");
            remember(tabId, {
              url: u, kind: pl ? "hls" : "page",
              label: pl ? "HLS" : "PAGE",
              title, size: "", bytes: 0,
            });
          }
          const prev = autoState.get(tabId) || {};
          // [SEC-FIX SEC-03] duration обязан быть конечным числом, иначе игнор.
          const dur = Number(msg.duration);
          autoState.set(tabId, { ...prev, duration: Number.isFinite(dur) ? dur : 0 });
        }
        if (await autoPref()) await autoCapture(tabId);
        sendResponse({ ok: true });
      } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "SET_AUTO") {
      try {
        await chrome.storage.local.set({ autoDownload: !!msg.value });
        sendResponse({ ok: true, value: !!msg.value });
      } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "GET_AUTO") {
      sendResponse({ value: await autoPref() });
    } else if (msg.type === "GET_STATUS") {
      const tabId = validTabId(msg.tabId, sender);
      const a = tabId != null ? autoState.get(tabId) : null;
      const progress = await queryDownloadProgress();
      sendResponse({
        busy: !!active || !!progress,
        label: active ? active.label : (progress ? "DOWNLOAD" : ""),
        progress,
        auto: a ? a.status : "",
        autoLabel: a ? a.label || "" : "",
        last: lastDl,
        helper: await helperUp(),
        history: await getHist(),
      });
    } else if (msg.type === "SHOW") {
      try {
        // [SEC-FIX SEC-03] id обязан быть положительным целым числом.
        if (typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0) throw new Error("bad id");
        // Проверяем существование записи в журнале браузера ДО вызова chrome.downloads.show (void API без Promise),
        // иначе Chromium/Vivaldi логирует "Unchecked runtime.lastError: Invalid downloadId".
        const item = await findDownloadItem(msg.id);
        if (!item) {
          const list = await getHist();
          histCache = list.filter((x) => x && x.downloadId !== msg.id);
          try { await chrome.storage.local.set({ "vl-history": histCache }); } catch { /* ignore */ }
          sendResponse({ ok: false, stale: true, error: "Запись удалена из загрузок браузера." });
        } else if (item.exists === false) {
          sendResponse({ ok: false, error: "Файл перемещён или удалён с диска." });
        } else {
          chrome.downloads.show(msg.id);
          sendResponse({ ok: true });
        }
      } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "DEL_FILE") {
      // Удаление файла с диска + из журнала
      try {
        // [SEC-FIX SEC-03] id обязан быть положительным целым числом.
        if (typeof msg.id !== "number" || !Number.isInteger(msg.id) || msg.id <= 0) throw new Error("bad id");
        const item = await findDownloadItem(msg.id);
        if (item) {
          if (item.state === "complete" && item.exists !== false) {
            try { await chrome.downloads.removeFile(msg.id); } catch { /* файла уже нет */ }
          }
          try { await chrome.downloads.erase({ id: msg.id }); } catch { /* ignore */ }
        }
        const list = await getHist();
        histCache = list.filter((x) => x && x.downloadId !== msg.id);
        try { await chrome.storage.local.set({ "vl-history": histCache }); } catch { /* ignore */ }
        sendResponse({ ok: true });
      } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "GET_SETTINGS") {
      sendResponse(await getDownloadPrefs());
    } else if (msg.type === "SET_SETTINGS") {
      try {
        const saveAs = !!msg.saveAs;
        const folder = saveAs ? P.sanitizeSubfolder(typeof msg.folder === "string" ? msg.folder : "") : "";
        await chrome.storage.local.set({ "vl-dl-folder": folder, "vl-save-as": saveAs });
        sendResponse({ ok: true, folder, saveAs });
      } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else if (msg.type === "CHECK_UPDATE") {
      sendResponse(await checkGithubUpdate());
    } else if (msg.type === "CLEAR_HIST") {
      // Чистка списка (файлы на диске не трогаем)
      try {
        const list = await getHist();
        for (const x of list) {
          if (x && typeof x.downloadId === "number" && Number.isInteger(x.downloadId) && x.downloadId > 0) {
            const item = await findDownloadItem(x.downloadId);
            if (item) {
              try { await chrome.downloads.erase({ id: x.downloadId }); } catch { /* ignore */ }
            }
          }
        }
        histCache = [];
        try { await chrome.storage.local.set({ "vl-history": [] }); } catch { /* ignore */ }
        sendResponse({ ok: true });
      } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
    } else sendResponse(null);
  })();
  return true;
});
