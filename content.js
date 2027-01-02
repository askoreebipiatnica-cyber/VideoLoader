"use strict";
/* Content-script: следит за <video>/<audio>, сообщает фону + отдаёт кандидатов из DOM. */
var chrome = globalThis.chrome || globalThis.browser;
if (!globalThis.__vlLoaded) {
globalThis.__vlLoaded = true;

let vlDead = false;
let vlTimer = 0;
const vlTimeouts = new Set();

function vlSetTimeout(fn, ms) {
  if (vlDead) return 0;
  const id = setTimeout(() => {
    vlTimeouts.delete(id);
    if (!vlDead) fn();
  }, ms);
  vlTimeouts.add(id);
  return id;
}

function vlCleanup() {
  if (vlDead) return;
  vlDead = true;
  try { clearInterval(vlTimer); } catch { /* ignore */ }
  for (const id of vlTimeouts) {
    try { clearTimeout(id); } catch { /* ignore */ }
  }
  vlTimeouts.clear();
  try { document.removeEventListener("play", onMediaPlay, true); } catch { /* ignore */ }
  try { document.removeEventListener("visibilitychange", onVisChange); } catch { /* ignore */ }
}

function vlSend(msg) {
  if (vlDead) return;
  try {
    const rt = typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null;
    if (!rt || !rt.sendMessage) { vlCleanup(); return; }
    const p = rt.sendMessage(msg);
    if (p && typeof p.catch === "function") p.catch(() => vlCleanup());
  } catch { vlCleanup(); }
}

function scrapeInline() {
  const out = [];
  const seen = new Set();
  const push = (u) => {
    if (!u || seen.has(u)) return;
    if (!/^https?:\/\//i.test(u)) return;
    seen.add(u);
    out.push(u);
  };
  try {
    // 1. Direct media elements in DOM
    document.querySelectorAll("video, audio, video source, audio source").forEach((el) => {
      const src = el.currentSrc || el.src || el.getAttribute("src") || "";
      if (src) push(src);
    });
    // 2. video_url / audio_url from embedded JSON scripts
    const html = (document.documentElement && document.documentElement.innerHTML) || "";
    const reV = /"video_?[Uu]rl"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    const reA = /"audio_?[Uu]rl"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let n = 0;
    const grab = (re) => {
      let mm;
      while ((mm = re.exec(html)) !== null && n < 20) {
        n++;
        try {
          const u = JSON.parse('"' + mm[1] + '"');
          if (/\.(mp4|webm|m4v|mov|ogv|mp3|m4a|ogg|oga|opus|wav|flac|aac)(\?|#|$)/i.test(u)
            || /cdninstagram|fbcdn|googlevideo|tiktokcdn|tiktokv|vxtiktok|suno\.ai|audiopipe/i.test(u)) push(u);
        } catch { /* skip broken fragment */ }
      }
    };
    grab(reV);
    grab(reA);
    // 3. Network resources fetched by player
    try {
      performance.getEntriesByType("resource").forEach((r) => {
        const u = r.name || "";
        if (/^https?:\/\//i.test(u) && !/\.(css|js|woff2?|ttf|png|jpe?g|gif|svg|webp|json|ico)(\?|#|$)/i.test(u)) push(u);
      });
    } catch { /* performance API restricted */ }
  } catch { /* restricted document */ }
  return out.slice(0, 30);
}

function videoState() {
  const v = document.querySelector("video") || document.querySelector("audio");
  if (!v) return null;
  return {
    paused: v.paused,
    time: v.currentTime || 0,
    duration: v.duration || 0,
    src: v.currentSrc || v.src || "",
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (chrome.runtime && chrome.runtime.id && sender && sender.id && sender.id !== chrome.runtime.id) {
    return false;
  }
  if (!msg || typeof msg.type !== "string" || msg.type !== "GET_INLINE_CANDIDATES") return false;
  sendResponse({ cands: scrapeInline() });
  return false;
});

let lastReportedKey = "";
function reportPlayback() {
  if (vlDead) return;
  const st = videoState();
  if (!st || st.paused || st.time <= 0) return;
  const key = `${location.href}|${st.src}`;
  if (key === lastReportedKey) return;
  lastReportedKey = key;
  vlSend({
    type: "VIDEO_PLAYING",
    pageUrl: location.href,
    pageTitle: document.title,
    duration: st.duration,
    cands: scrapeInline(),
  });
}

function onMediaPlay(e) {
  if (e.target && (e.target.tagName === "VIDEO" || e.target.tagName === "AUDIO")) {
    vlSetTimeout(reportPlayback, 1500);
  }
}

function onVisChange() {
  if (!document.hidden) vlSetTimeout(reportPlayback, 400);
}

document.addEventListener("play", onMediaPlay, true);
document.addEventListener("visibilitychange", onVisChange);
vlTimer = setInterval(reportPlayback, 5000);
}
