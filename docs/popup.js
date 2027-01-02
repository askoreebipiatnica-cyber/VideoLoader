"use strict";
/* VideoLoader 5.0.0 Popup: тема, язык, вставка URL, прогресс, журнал, авто-сохранение. */
var chrome = globalThis.chrome || globalThis.browser;

/* Preview-only adapter when opened outside Chrome/Firefox extension runtime (e.g., AI Studio Preview).
 * Never runs when real chrome.runtime.sendMessage exists. */
const IS_PREVIEW = !(chrome && chrome.runtime && typeof chrome.runtime.sendMessage === "function");
if (IS_PREVIEW) {
  document.documentElement.classList.add("web-preview");
  chrome = createPreviewChrome();
}

function createPreviewChrome() {
  const PREF_KEY = "vl-preview-store";
  let mem = { "vl-theme": "light", "vl-lang": "ru", autoDownload: false, "vl-history": [] };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (raw) mem = { ...mem, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  const saveMem = () => {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(mem)); } catch { /* ignore */ }
  };

  let simTimer = 0;
  let simActive = null;
  let simLast = null;
  let nextId = 100;

  return {
    i18n: { getUILanguage: () => navigator.language || "ru" },
    runtime: {
      getURL: (p) => p,
      getManifest: () => ({ version: "5.0.0" }),
      sendMessage: async (msg) => {
        if (!msg || typeof msg.type !== "string") return null;
        if (msg.type === "GET_AUTO") return { value: !!mem.autoDownload };
        if (msg.type === "SET_AUTO") {
          mem.autoDownload = !!msg.value;
          saveMem();
          return { ok: true, value: mem.autoDownload };
        }
        if (msg.type === "GET_STATUS") {
          return {
            busy: !!simActive,
            label: simActive ? simActive.stage : "",
            progress: simActive ? {
              id: simActive.id,
              filename: simActive.filename,
              bytesReceived: simActive.bytesReceived,
              totalBytes: simActive.totalBytes,
              percent: simActive.percent,
              etaSec: simActive.etaSec,
            } : null,
            auto: "",
            autoLabel: "",
            last: simLast,
            helper: false,
            history: Array.isArray(mem["vl-history"]) ? mem["vl-history"] : [],
          };
        }
        if (msg.type === "RESOLVE_DOWNLOAD") {
          const P = globalThis.VideoLoaderParser;
          const norm = P ? P.normalizeInput(msg.url) : (String(msg.url || "").trim());
          if (!norm) return { ok: false, code: "BAD_URL" };
          if (P && P.isPlaylist(norm, "")) return { ok: false, code: "PLAYLIST" };
          clearInterval(simTimer);
          const id = ++nextId;
          const base = norm.split(/[?#]/)[0].split("/").filter(Boolean).pop() || "Brand_film_final";
          const fname = /\.(mp4|webm|mp3|wav)$/i.test(base) ? base : `${base.slice(0, 28)}.mp4`;
          const total = 24 * 1024 * 1024;
          simActive = { id, filename: fname, stage: "DOWNLOAD", bytesReceived: 0, totalBytes: total, percent: 0, etaSec: 4 };
          return new Promise((resolve) => {
            const started = Date.now();
            simTimer = setInterval(() => {
              if (!simActive || simActive.id !== id) {
                clearInterval(simTimer);
                resolve({ ok: false, cancelled: true });
                return;
              }
              const elapsed = Date.now() - started;
              const ratio = Math.min(1, elapsed / 2200);
              const pct = Math.min(99, Math.round(ratio * 100));
              simActive.percent = pct;
              simActive.bytesReceived = Math.round(total * (pct / 100));
              simActive.etaSec = Math.max(1, Math.ceil((2200 - elapsed) / 1000));
              if (ratio >= 1) {
                clearInterval(simTimer);
                simActive = null;
                const entry = { filename: fname, url: norm, at: Date.now(), downloadId: id, state: "done" };
                mem["vl-history"] = [entry, ...(mem["vl-history"] || []).filter((x) => x && x.downloadId !== id)].slice(0, 7);
                saveMem();
                simLast = { ok: true, filename: fname, totalBytes: total, at: Date.now() };
                resolve({ ok: true, filename: fname, id, totalBytes: total });
              }
            }, 90);
          });
        }
        if (msg.type === "CANCEL") {
          if (!simActive) return { ok: false };
          clearInterval(simTimer);
          simActive = null;
          return { ok: true };
        }
        if (msg.type === "CLEAR_HIST") {
          mem["vl-history"] = [];
          saveMem();
          return { ok: true };
        }
        if (msg.type === "DEL_FILE") {
          mem["vl-history"] = (mem["vl-history"] || []).filter((x) => x && x.downloadId !== msg.id);
          saveMem();
          return { ok: true };
        }
        if (msg.type === "SHOW") {
          return { ok: true };
        }
        if (msg.type === "GET_SETTINGS") {
          const saveAs = !!mem["vl-save-as"];
          return { folder: saveAs ? (mem["vl-dl-folder"] || "") : "", saveAs };
        }
        if (msg.type === "SET_SETTINGS") {
          const P = globalThis.VideoLoaderParser;
          const saveAs = !!msg.saveAs;
          const folder = saveAs
            ? (P && P.sanitizeSubfolder ? P.sanitizeSubfolder(msg.folder || "") : String(msg.folder || "").trim())
            : "";
          mem["vl-dl-folder"] = folder;
          mem["vl-save-as"] = saveAs;
          saveMem();
          return { ok: true, folder, saveAs };
        }
        if (msg.type === "CHECK_UPDATE") {
          return {
            ok: true,
            current: "5.0.0",
            latest: "5.0.0",
            hasUpdate: false,
            url: "https://github.com/askoreebipiatnica-cyber/VideoLoader/releases",
          };
        }
        return null;
      },
    },
    tabs: {
      query: async () => [{ id: 1, url: "https://www.instagram.com/reel/Brand_film_final/" }],
      create: async () => ({}),
    },
    storage: {
      local: {
        get: async (k) => {
          if (Array.isArray(k)) {
            const o = {};
            for (const key of k) if (mem[key] !== undefined) o[key] = mem[key];
            return o;
          }
          return k && mem[k] !== undefined ? { [k]: mem[k] } : {};
        },
        set: async (o) => { Object.assign(mem, o); saveMem(); },
      },
    },
  };
}

const $ = (id) => document.getElementById(id);
const appEl = $("app");
const urlInput = $("url");
const puckGoBtn = $("puck-go");
const stopBtn = $("stop");
const urlBtn = $("url-btn");
const clearBtn = $("hist-clear");
const statusEl = $("status");
const autoHint = $("auto-hint");
const autoSw = $("auto-sw");
const histNoteEl = $("hist-note");
const histEl = $("hist");
const progNameEl = $("prog-name");
const progMetaEl = $("prog-meta");
const progPctEl = $("prog-pct");
const progCancelBtn = $("prog-cancel");
const barFillEl = $("bar-fill");
const mergedLblEl = $("merged-lbl");
const settingsBtn = $("settings-btn");
const settingsPop = $("settings-pop");
const dlFolderInput = $("dl-folder");
const pickDirBtn = $("pick-dir");
const dirPickerInput = $("dir-picker");
const saveAsSw = $("save-as");
const checkUpdBtn = $("check-upd");
const updStatusEl = $("upd-status");

let lastShownAt = 0;
let doneTimer = 0;
let pollTimer = 0;
let polling = false;
let lastResult = null;
let lastProgress = null;
let isBusy = false;
let currentStage = "";

/* --- i18n: единый источник _locales --- */
const LANGS = ["ru", "en", "de", "zh", "kk", "ko"];
let STR = {};
function t(k) { return STR[k] !== undefined ? STR[k] : k; }
function setText(id, s) { const el = $(id); if (el) el.textContent = s; }

function browserLang() {
  try {
    const u = String((chrome.i18n && chrome.i18n.getUILanguage ? chrome.i18n.getUILanguage() : "en") || "en").toLowerCase();
    if (u.startsWith("zh")) return "zh";
    const s = u.split(/[-_]/)[0];
    return LANGS.includes(s) ? s : "en";
  } catch { return "en"; }
}

let langSeq = 0;
async function loadDict(lang) {
  const my = ++langSeq;
  const d = {};
  const chain = lang === "auto" ? [browserLang(), "en"] : [lang, "en"];
  for (const l of chain) {
    if (my !== langSeq) return;
    try {
      const r = await fetch(chrome.runtime.getURL(`_locales/${l}/messages.json`));
      const j = await r.json();
      for (const k of Object.keys(j)) {
        if (d[k] === undefined && j[k] && typeof j[k].message === "string") d[k] = j[k].message;
      }
    } catch { /* fallback to next locale in chain */ }
  }
  if (my !== langSeq) return;
  STR = d;
}

function applyStrings() {
  setText("lbl-url", t("ui_input_label"));
  urlInput.placeholder = t("ui_input_ph");
  setText("url-btn-lbl", t("ui_url_btn"));
  urlBtn.title = t("ui_url_title");
  puckGoBtn.title = t("ui_download");
  puckGoBtn.setAttribute("aria-label", t("ui_download"));
  progCancelBtn.title = t("ui_stop");
  progCancelBtn.setAttribute("aria-label", t("ui_cancel"));
  setText("auto-lbl", t("ui_auto"));
  setText("hist-title", t("ui_hist"));
  clearBtn.textContent = t("ui_clear");
  settingsBtn.title = t("ui_settings");
  settingsBtn.setAttribute("aria-label", t("ui_settings"));
  settingsPop.setAttribute("aria-label", t("ui_settings"));
  setText("lbl-dl-folder", t("ui_dl_folder"));
  dlFolderInput.placeholder = t("ui_dl_folder_ph");
  if (pickDirBtn) {
    pickDirBtn.title = t("ui_pick_folder");
    pickDirBtn.setAttribute("aria-label", t("ui_pick_folder"));
  }
  setText("lbl-save-as", t("ui_save_as"));
  setText("lbl-check-upd", t("ui_check_upd"));
  checkUpdBtn.title = t("ui_check_upd");
  checkUpdBtn.setAttribute("aria-label", t("ui_check_upd"));
  document.querySelector('[data-set-theme="light"]').title = t("ui_th_light");
  document.querySelector('[data-set-theme="auto"]').title = t("ui_th_auto");
  document.querySelector('[data-set-theme="dark"]').title = t("ui_th_dark");
  $("lang").title = t("ui_lang");

  if (appEl.dataset.state === "busy") {
    renderBusy(currentStage, lastProgress);
  } else if (appEl.dataset.state === "done" && lastResult && lastResult.ok) {
    renderDone(lastResult.filename, lastResult.totalBytes);
  } else if (lastResult) {
    showResult(lastResult);
  } else {
    setStatus(t("ui_status_default"));
  }
}

async function initLang() {
  const { "vl-lang": saved = "auto" } = await chrome.storage.local.get("vl-lang");
  $("lang").value = saved;
  await loadDict(saved);
  applyStrings();
  $("lang").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ "vl-lang": e.target.value });
    await loadDict(e.target.value);
    applyStrings();
    showFoot();
    refreshStatus();
  });
}

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = "status" + (cls ? " " + cls : "");
  if (histNoteEl) {
    const showInHist = cls === "err" || cls === "ok";
    histNoteEl.textContent = showInHist ? text : "";
    histNoteEl.className = "hist-note" + (cls ? " " + cls : "");
  }
}

function errText(res) {
  if (res && typeof res.code === "string" && STR["err_" + res.code] !== undefined) {
    return STR["err_" + res.code] + (res.detail || "");
  }
  return (res && res.error) || t("ui_unknown");
}

function stageText(label) {
  const key = "st_" + label;
  return STR[key] !== undefined ? STR[key] : (label || t("ui_downloading"));
}

function fmtMB(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  if (n < 1048576) return Math.round(n / 1024) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

function fileExtLabel(name) {
  const m = String(name || "").match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toUpperCase() : "MP4";
}

function setViewState(mode) {
  appEl.dataset.state = mode;
  puckGoBtn.disabled = mode === "busy";
}

function renderBusy(label, progress) {
  clearTimeout(doneTimer);
  isBusy = true;
  currentStage = label || "FETCH";
  lastProgress = progress || null;
  setViewState("busy");

  const fname = (progress && progress.filename) || guessFilename(urlInput.value) || t("ui_file");
  progNameEl.textContent = fname;

  const pct = progress && typeof progress.percent === "number" ? progress.percent : null;
  if (pct !== null) {
    progPctEl.textContent = pct + "%";
    barFillEl.classList.remove("indeterminate");
    barFillEl.style.width = pct + "%";
    mergedLblEl.textContent = `${t("ui_downloading")} ${pct}%`;

    const parts = [fileExtLabel(fname)];
    if (progress.totalBytes > 0) {
      parts.push(`${fmtMB(progress.bytesReceived)} ${t("ui_of")} ${fmtMB(progress.totalBytes)}`);
    }
    if (progress.etaSec) {
      parts.push(`${progress.etaSec} ${t("ui_sec_left")}`);
    }
    progMetaEl.textContent = parts.join(" · ");
  } else {
    progPctEl.textContent = "…";
    barFillEl.classList.add("indeterminate");
    barFillEl.style.width = "38%";
    const st = stageText(currentStage);
    progMetaEl.textContent = st;
    mergedLblEl.textContent = st + "…";
  }
}

function renderDone(filename, totalBytes) {
  clearTimeout(doneTimer);
  isBusy = false;
  setViewState("done");
  const fname = filename || t("ui_file");
  progNameEl.textContent = fname;
  const sizeStr = fmtMB(totalBytes);
  progMetaEl.textContent = sizeStr ? `${t("ui_downloaded")} · ${sizeStr}` : t("ui_downloaded");
  progPctEl.textContent = "100%";
  barFillEl.classList.remove("indeterminate");
  barFillEl.style.width = "100%";
  mergedLblEl.textContent = t("ui_downloaded");

  doneTimer = setTimeout(() => {
    if (appEl.dataset.state === "done") {
      setViewState("idle");
      setStatus(t("ui_ok") + fname, "ok");
    }
  }, 1500);
}

function showResult(res) {
  lastResult = res || null;
  if (res && res.ok) {
    renderDone(res.filename, res.totalBytes);
    return;
  }
  clearTimeout(doneTimer);
  isBusy = false;
  setViewState("idle");
  if (res && res.cancelled) setStatus(t("ui_stopped"), "");
  else if (res && res.needPlayback) setStatus(t("ui_needplay"), "err");
  else setStatus(t("ui_fail") + errText(res), "err");
}

function guessFilename(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    const seg = u.pathname.split("/").filter(Boolean).pop();
    if (seg && seg.length > 1) return seg.slice(0, 48);
    return u.hostname.replace(/^www\./, "");
  } catch { return ""; }
}

/* --- Тема: light / auto / dark --- */
function applyTheme(mode) {
  document.documentElement.dataset.theme = mode;
}

async function initTheme() {
  const { "vl-theme": saved = "light" } = await chrome.storage.local.get("vl-theme");
  applyTheme(saved);
  document.querySelectorAll("[data-set-theme]").forEach((b) => {
    b.classList.toggle("on", b.dataset.setTheme === saved);
    b.addEventListener("click", async () => {
      await chrome.storage.local.set({ "vl-theme": b.dataset.setTheme });
      applyTheme(b.dataset.setTheme);
      document.querySelectorAll("[data-set-theme]").forEach((x) =>
        x.classList.toggle("on", x === b));
    });
  });
}

function fmtTime(at) {
  try {
    const d = new Date(at);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  } catch { return ""; }
}

function renderHist(items) {
  histEl.replaceChildren();
  if (!Array.isArray(items) || !items.length) {
    appEl.dataset.hasHist = "0";
    return;
  }
  appEl.dataset.hasHist = "1";
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const li = document.createElement("li");
    li.className = "hist-item";

    const badge = document.createElement("span");
    badge.className = "hist-badge" + (it.state === "failed" ? " failed" : "");
    badge.textContent = it.state === "failed" ? "✕" : it.state === "done" ? "✓" : "…";
    badge.title = it.state || "";

    const meta = document.createElement("div");
    meta.className = "hist-meta";
    const nameEl = document.createElement("div");
    nameEl.className = "hist-name";
    nameEl.textContent = it.filename || t("ui_file");
    const timeEl = document.createElement("div");
    timeEl.className = "hist-time";
    timeEl.textContent = fmtTime(it.at);
    meta.append(nameEl, timeEl);

    li.append(badge, meta);

    if (it.downloadId != null) {
      const sh = document.createElement("button");
      sh.type = "button";
      sh.className = "mini-key";
      sh.textContent = t("ui_show");
      sh.addEventListener("click", async () => {
        const res = await chrome.runtime.sendMessage({ type: "SHOW", id: it.downloadId }).catch((e) => ({ ok: false, error: e.message }));
        if (!(res && res.ok)) {
          setStatus(t("ui_no_show") + errText(res), "err");
          if (res && res.stale) refreshStatus();
        }
      });

      const del = document.createElement("button");
      del.type = "button";
      del.className = "mini-key del";
      del.textContent = "✕";
      del.title = t("ui_del_title");
      del.setAttribute("aria-label", `${t("ui_del_title")}: ${it.filename || ""}`);
      let armedTimer = 0;
      del.addEventListener("click", async () => {
        // Inline two-step confirmation avoids browser confirm() popups closing extension windows
        if (!del.classList.contains("armed")) {
          del.classList.add("armed");
          del.textContent = "?";
          armedTimer = setTimeout(() => {
            del.classList.remove("armed");
            del.textContent = "✕";
          }, 2600);
          return;
        }
        clearTimeout(armedTimer);
        const res = await chrome.runtime.sendMessage({ type: "DEL_FILE", id: it.downloadId }).catch((e) => ({ ok: false, error: e.message }));
        if (res && res.ok) {
          setViewState("idle");
          setStatus(t("ui_deleted"), "");
          refreshStatus();
        } else {
          setStatus(t("ui_not_deleted") + errText(res), "err");
        }
      });

      li.append(sh, del);
    }
    histEl.append(li);
  }
}

async function refreshStatus() {
  if (polling) return;
  polling = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const st = await chrome.runtime.sendMessage({ type: "GET_STATUS", tabId: tab && tab.id }).catch(() => null);
    if (!st) return;

    renderHist(st.history);

    if (st.auto) {
      autoHint.textContent = "• " + (STR["au_" + st.autoLabel] !== undefined ? STR["au_" + st.autoLabel] : (st.autoLabel || ""));
    } else {
      autoHint.textContent = "";
    }

    if (st.busy) {
      renderBusy(st.label, st.progress);
    } else if (isBusy) {
      isBusy = false;
      if (st.last && st.last.at !== lastShownAt) {
        lastShownAt = st.last.at;
        lastResult = { ok: !!st.last.ok, filename: st.last.filename, totalBytes: st.last.totalBytes, error: st.last.error };
        if (st.last.ok) renderDone(st.last.filename, st.last.totalBytes);
        else {
          setViewState("idle");
          setStatus(t("ui_dl_fail") + (st.last.error || t("ui_unknown")), "err");
        }
      } else if (appEl.dataset.state === "busy") {
        setViewState("idle");
      }
    } else if (st.last && st.last.at !== lastShownAt) {
      lastShownAt = st.last.at;
      lastResult = { ok: !!st.last.ok, filename: st.last.filename, totalBytes: st.last.totalBytes, error: st.last.error };
      if (st.last.ok) {
        setStatus(t("ui_ok") + (st.last.filename || t("ui_file")), "ok");
      } else {
        setStatus(t("ui_dl_fail") + (st.last.error || t("ui_unknown")), "err");
      }
    }
  } catch (e) {
    setViewState("idle");
    setStatus(t("ui_bg_down") + (e && e.message ? e.message : e), "err");
  } finally {
    polling = false;
  }
}

function isSafeInputUrl(raw) {
  const P = globalThis.VideoLoaderParser;
  if (P && typeof P.normalizeInput === "function") return P.normalizeInput(raw);
  const s = String(raw || "").trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "https://" + s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch { return null; }
}

async function startDownload() {
  const raw = urlInput.value.trim();
  if (!raw) {
    setViewState("idle");
    setStatus(t("ui_empty"), "err");
    urlInput.focus();
    return;
  }
  const safe = isSafeInputUrl(raw);
  if (!safe) {
    setViewState("idle");
    setStatus(t("err_BAD_URL"), "err");
    return;
  }
  renderBusy("FETCH", null);
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = await chrome.runtime.sendMessage({ type: "RESOLVE_DOWNLOAD", url: safe, tabId: tab && tab.id });
    if (res && res.ok) lastShownAt = Date.now();
    showResult(res);
  } catch (e) {
    setViewState("idle");
    setStatus(t("ui_err") + (e && e.message ? e.message : e), "err");
  }
  refreshStatus();
}

async function cancelDownload() {
  if (appEl.dataset.state === "done") {
    clearTimeout(doneTimer);
    setViewState("idle");
    return;
  }
  setStatus(t("ui_stopping"));
  try {
    const res = await chrome.runtime.sendMessage({ type: "CANCEL" });
    isBusy = false;
    setViewState("idle");
    if (res && res.ok) setStatus(t("ui_stopped"), "");
    else setStatus(t("ui_nothing"), "");
  } catch (e) {
    setViewState("idle");
    setStatus(t("ui_err") + (e && e.message ? e.message : e), "err");
  }
  refreshStatus();
}

async function insertUrlFromTabOrClipboard() {
  let picked = "";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && typeof tab.url === "string" && /^https?:\/\//i.test(tab.url)) {
      picked = tab.url;
    }
  } catch { /* fallback to clipboard */ }

  if (!picked && navigator.clipboard && typeof navigator.clipboard.readText === "function") {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      const safe = isSafeInputUrl(clip);
      if (safe) picked = safe;
    } catch { /* clipboard denied */ }
  }

  if (picked) {
    urlInput.value = picked;
    urlInput.focus();
    try { urlInput.setSelectionRange(0, 0); } catch { /* ignore */ }
    urlInput.scrollLeft = 0;
    setViewState("idle");
    setStatus(t("ui_url_inserted"), "ok");
  } else {
    setViewState("idle");
    setStatus(t("ui_url_none"), "err");
  }
}

/* --- Settings Popover: Download Folder & GitHub Update Check --- */
function setSettingsOpen(open) {
  settingsPop.hidden = !open;
  settingsBtn.classList.toggle("on", open);
  settingsBtn.setAttribute("aria-expanded", String(open));
}

async function pickDirectoryViaOS() {
  // Primary: File System Access API (opens native Windows Explorer / macOS Finder / Linux folder dialog)
  if (typeof window.showDirectoryPicker === "function") {
    try {
      const handle = await window.showDirectoryPicker({
        id: "videoloader-dl-dir",
        mode: "read",
        startIn: "downloads",
      });
      if (handle && typeof handle.name === "string" && handle.name.trim()) {
        return { ok: true, name: handle.name.trim() };
      }
      return { ok: false, cancelled: true };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { ok: false, cancelled: true };
      }
      // SecurityError (e.g. cross-origin iframe) or unsupported option -> fall back to webkitdirectory input
    }
  }

  // Fallback: native OS folder chooser via hidden <input type="file" webkitdirectory>
  if (dirPickerInput) {
    return await new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        dirPickerInput.removeEventListener("change", onChange);
        dirPickerInput.removeEventListener("cancel", onCancel);
        window.removeEventListener("focus", onFocus);
        resolve(res);
      };
      const onChange = () => {
        const files = dirPickerInput.files;
        let name = "";
        if (files && files.length > 0) {
          const rel = String(files[0].webkitRelativePath || "");
          name = rel.split("/")[0] || "";
        }
        dirPickerInput.value = "";
        if (name) done({ ok: true, name });
        else done({ ok: false, cancelled: true });
      };
      const onCancel = () => {
        dirPickerInput.value = "";
        done({ ok: false, cancelled: true });
      };
      const onFocus = () => {
        setTimeout(() => {
          if (!settled && (!dirPickerInput.files || dirPickerInput.files.length === 0)) {
            done({ ok: false, cancelled: true });
          }
        }, 400);
      };
      dirPickerInput.value = "";
      dirPickerInput.addEventListener("change", onChange, { once: true });
      dirPickerInput.addEventListener("cancel", onCancel, { once: true });
      window.addEventListener("focus", onFocus, { once: true });
      try {
        dirPickerInput.click();
      } catch {
        done({ ok: false, unsupported: true });
      }
    });
  }

  return { ok: false, unsupported: true };
}

function syncFolderInputState() {
  const manual = !!saveAsSw.checked;
  dlFolderInput.disabled = !manual;
  if (!manual) dlFolderInput.value = "";
}

async function initSettings() {
  try {
    const s = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
    const manual = !!(s && s.saveAs);
    saveAsSw.checked = manual;
    dlFolderInput.value = manual && typeof s.folder === "string" ? s.folder : "";
    syncFolderInputState();
  } catch {
    syncFolderInputState();
  }
  const ver = (chrome.runtime && typeof chrome.runtime.getManifest === "function" && chrome.runtime.getManifest().version) || "5.0.0";
  updStatusEl.textContent = "v" + ver;

  const persist = async () => {
    const manual = !!saveAsSw.checked;
    const res = await chrome.runtime.sendMessage({
      type: "SET_SETTINGS",
      folder: manual ? dlFolderInput.value : "",
      saveAs: manual,
    }).catch(() => null);
    if (res && res.ok && typeof res.folder === "string") {
      dlFolderInput.value = manual ? res.folder : "";
    }
  };

  let pickingDir = false;
  const openExplorerForFolder = async (revertOnCancel) => {
    if (pickingDir) return;
    pickingDir = true;
    try {
      const picked = await pickDirectoryViaOS();
      if (picked && picked.ok && picked.name) {
        saveAsSw.checked = true;
        syncFolderInputState();
        dlFolderInput.value = picked.name;
        await persist();
      } else if (picked && picked.unsupported) {
        // Browser does not support direct directory picker: keep saveAs enabled so Save-As Explorer opens on download
        saveAsSw.checked = true;
        syncFolderInputState();
        await persist();
      } else if (revertOnCancel) {
        saveAsSw.checked = false;
        syncFolderInputState();
        await persist();
      }
    } finally {
      pickingDir = false;
    }
  };

  dlFolderInput.addEventListener("change", persist);
  dlFolderInput.addEventListener("blur", persist);

  saveAsSw.addEventListener("change", async () => {
    if (saveAsSw.checked) {
      await openExplorerForFolder(true);
    } else {
      syncFolderInputState();
      await persist();
    }
  });

  if (pickDirBtn) {
    pickDirBtn.addEventListener("click", async () => {
      await openExplorerForFolder(!saveAsSw.checked);
    });
  }

  settingsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setSettingsOpen(settingsPop.hidden);
  });

  document.addEventListener("click", (e) => {
    if (!settingsPop.hidden && !settingsPop.contains(e.target) && e.target !== settingsBtn && !settingsBtn.contains(e.target)) {
      setSettingsOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !settingsPop.hidden) setSettingsOpen(false);
  });

  checkUpdBtn.addEventListener("click", async () => {
    if (checkUpdBtn.classList.contains("spinning")) return;
    checkUpdBtn.classList.add("spinning");
    updStatusEl.className = "upd-status";
    updStatusEl.textContent = t("ui_upd_checking");
    try {
      const res = await chrome.runtime.sendMessage({ type: "CHECK_UPDATE" });
      updStatusEl.replaceChildren();
      if (!res || !res.ok) {
        updStatusEl.className = "upd-status err";
        updStatusEl.textContent = t("ui_upd_err");
      } else if (res.hasUpdate) {
        updStatusEl.className = "upd-status ok";
        const link = document.createElement("a");
        link.href = res.url || "https://github.com/askoreebipiatnica-cyber/VideoLoader/releases";
        link.textContent = `${t("ui_upd_avail")}v${res.latest}`;
        link.addEventListener("click", (ev) => {
          ev.preventDefault();
          if (chrome.tabs && typeof chrome.tabs.create === "function") {
            chrome.tabs.create({ url: link.href });
          }
        });
        updStatusEl.append(link);
      } else {
        updStatusEl.className = "upd-status ok";
        updStatusEl.textContent = `${t("ui_upd_latest")} (v${res.current || ver})`;
      }
    } catch {
      updStatusEl.className = "upd-status err";
      updStatusEl.textContent = t("ui_upd_err");
    } finally {
      checkUpdBtn.classList.remove("spinning");
    }
  });
}

puckGoBtn.addEventListener("click", startDownload);
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    startDownload();
  }
});

urlBtn.addEventListener("click", insertUrlFromTabOrClipboard);
stopBtn.addEventListener("click", cancelDownload);
progCancelBtn.addEventListener("click", cancelDownload);

clearBtn.addEventListener("click", async () => {
  urlInput.value = "";
  lastResult = null;
  const res = await chrome.runtime.sendMessage({ type: "CLEAR_HIST" }).catch((e) => ({ ok: false, error: e.message }));
  setViewState("idle");
  if (res && res.ok) {
    setStatus(t("ui_cleared"), "");
    refreshStatus();
  } else {
    setStatus(t("ui_not_cleared") + errText(res), "err");
  }
});

async function initAuto() {
  const r = await chrome.runtime.sendMessage({ type: "GET_AUTO" }).catch(() => null);
  autoSw.checked = !!(r && r.value);
  autoSw.addEventListener("change", async () => {
    await chrome.storage.local.set({ autoDownload: autoSw.checked }).catch(() => {});
    await chrome.runtime.sendMessage({ type: "SET_AUTO", value: autoSw.checked }).catch(() => {});
  });
}

async function showFoot() {
  try {
    const st = await chrome.runtime.sendMessage({ type: "GET_STATUS" }).catch(() => null);
    const h = st && st.helper ? " · " + t("ui_helper_on") : "";
    const ver = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "5.0.0";
    $("foot-ver").textContent = `VideoLoader ${ver}${h}`;
  } catch {
    $("foot-ver").textContent = "VideoLoader 5.0.0";
  }
}

$("donate").addEventListener("click", (e) => {
  if (!IS_PREVIEW && chrome.tabs && typeof chrome.tabs.create === "function") {
    e.preventDefault();
    chrome.tabs.create({ url: "https://pay.cloudtips.ru/p/ac545b44" }).catch(() => {});
  }
});

/* Clean lifecycle polling */
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (!document.hidden) refreshStatus();
  }, IS_PREVIEW ? 140 : 800);
}

window.addEventListener("pagehide", () => {
  clearInterval(pollTimer);
  clearTimeout(doneTimer);
});

initTheme();
initLang();
initSettings();
initAuto();
refreshStatus();
showFoot();
startPolling();
