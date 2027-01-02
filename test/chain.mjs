// End-to-end: цепочка resolveDownload на фикстурах, chrome/fetch подменены.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FTYP = [0, 0, 0, 24, 102, 116, 121, 112];
const MOOF = [0, 0, 0, 16, 109, 111, 111, 102];
const FULL = [...FTYP, 0, 0, 0, 32, 109, 100, 97, 116, 1, 2, 3, 4]; // ftyp + mdat
const INIT = [...FTYP, 0, 0, 0, 12, 109, 111, 111, 118]; // ftyp + moov, без медиа (как твой 818-байтный файл)
const ID3 = [0x49, 0x44, 0x33, 4, 0, 0, 0, 0]; // mp3-заголовок
const RIFF = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]; // wav-заголовок

const IG_HTML =
  `<html><head><meta property="og:video" content="https://cdn.test/frag.mp4"></head>` +
  `<body><script>{"video_url":"https:\\/\\/cdn.test\\/full.mp4?x=1"}</script></body></html>`;
const FRAG_ONLY_HTML =
  `<html><body><script>{"video_url":"https://cdn.test/frag.mp4"}</script></body></html>`;

function makeFetch(routes) {
  return async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1:8765/status")) {
      if (routes.helper === "up" || routes.helper === "up-fail" || routes.helper === "up-traversal") {
        return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => '{"ok":true}', arrayBuffer: async () => new Uint8Array(0).buffer };
      }
      throw new Error("connect refused");
    }
    if (u.startsWith("http://127.0.0.1:8765/download")) {
      const body = routes.helper === "up"
        ? '{"ok":true,"file":"/file/v.mp4","filename":"v.mp4"}'
        : routes.helper === "up-traversal"
        ? '{"ok":true,"file":"/file/../../etc/passwd","filename":"passwd"}'
        : '{"ok":false,"error":"nope"}';
      if (!routes.helper) throw new Error("connect refused");
      return {
        ok: true, status: 200, headers: { get: () => "application/json" },
        text: async () => body, json: async () => JSON.parse(body),
        arrayBuffer: async () => new Uint8Array(0).buffer,
      };
    }
    const range = opts.headers && opts.headers.Range;
    const bytes = (arr, ct, total) => ({
      ok: true,
      status: range ? 206 : 200,
      headers: {
        get: (n) => {
          const k = String(n).toLowerCase();
          if (k === "content-type") return ct;
          if (k === "content-range") return total ? `bytes 0-${arr.length - 1}/${total}` : null;
          return null;
        },
      },
      text: async () => routes.text(u),
      arrayBuffer: async () => new Uint8Array(arr).buffer,
    });
    if (opts.method === "HEAD") {
      return { ok: true, status: 200, headers: { get: (n) => (String(n).toLowerCase() === "content-type" ? "text/html" : null) } };
    }
    if (u.includes("frag.mp4")) return bytes(MOOF, "video/mp4", 19263);
    if (u.includes("init.mp4")) return bytes(INIT, "video/mp4", 818);
    if (u.includes("full.mp4")) return bytes(FULL, "video/mp4", 5000000);
    if (u.includes("track.mp3")) return bytes(ID3, "audio/mpeg", 4000000);
    if (u.includes("song.wav")) return bytes(RIFF, "audio/wav", 30000000);
    if (u.includes("/api/v1/media/") || u.includes("/api/graphql")) {
      if (!routes.api) throw new Error("ig api blocked");
      const j = JSON.stringify({ items: [{ video_versions: [{ url: "https://cdn.test/full.mp4", width: 720 }] }] });
      return {
        ok: true, status: 200, headers: { get: () => "application/json" },
        text: async () => j, json: async () => JSON.parse(j),
        arrayBuffer: async () => new Uint8Array(0).buffer,
      };
    }
    return { ok: true, status: 200, headers: { get: () => "text/html" }, text: async () => routes.text(u), arrayBuffer: async () => new Uint8Array(0).buffer };
  };
}

function makeCtx(routes) {
  const calls = [];
  const store = {};
  let msgFn = null;
  const dlOps = [];
  const dlItems = new Map();
  const sandbox = {
    console,
    setTimeout, clearTimeout,
    AbortController, Blob, URL,
    URLSearchParams,
    fetch: makeFetch(routes),
    chrome: {
      webRequest: { onResponseStarted: { addListener() {} } },
      tabs: { onRemoved: { addListener() {} }, query: async () => [],
        sendMessage: async () => {
          if (routes.tabFail) throw new Error("Could not establish connection. Receiving end does not exist.");
          return { cands: routes.tabCands || [] };
        } },
      downloads: {
        download: async (o) => { calls.push(o); dlItems.set(7, { id: 7, state: "complete", exists: true, filename: o.filename }); return 7; },
        search: async (q) => (q && q.id != null && dlItems.has(q.id) ? [dlItems.get(q.id)] : []),
        cancel: async (id) => { dlOps.push({ op: "cancel", id }); },
        erase: async (q) => { dlOps.push({ op: "erase", id: q && q.id }); if (q && q.id != null) dlItems.delete(q.id); },
        removeFile: async (id) => { dlOps.push({ op: "removeFile", id }); },
        show: (id) => { dlOps.push({ op: "show", id }); },
        onChanged: { addListener() {} },
      },
      runtime: { id: "test-ext-id", onMessage: { addListener(fn) { msgFn = fn; } } },
      storage: {
        local: {
          get: async (k) => {
            if (Array.isArray(k)) {
              const o = {};
              for (const key of k) if (store[key] !== undefined) o[key] = store[key];
              return o;
            }
            return k && store[k] !== undefined ? { [k]: store[k] } : {};
          },
          set: async (o) => { Object.assign(store, o); },
        },
      },
    },
    importScripts: (...files) => {
      for (const f of files) vm.runInContext(fs.readFileSync(path.join(DIR, f), "utf8"), ctx, { filename: f });
    },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(DIR, "background.js"), "utf8"), ctx, { filename: "background.js" });
  const send = (m, sender) => new Promise((res) => msgFn(m, sender !== undefined ? sender : { id: "test-ext-id" }, res));
  return { ctx, calls, store, send, dlOps, dlItems };
}

let pass = 0, fail = 0;
function eq(name, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + "\n  got:  " + a + "\n  want: " + b); }
}

// Сценарий 1: og:video — фрагмент, video_url — цельный => качаем video_url
{
  const { ctx, calls } = makeCtx({ text: () => IG_HTML });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain ig downloads page video", { ok: r.ok, note: r.note }, { ok: true, note: "page" });
  eq("chain ig url is full", calls.length === 1 && calls[0].url, "https://cdn.test/full.mp4?x=1");
  eq("chain ig filename mp4", calls.length === 1 && calls[0].filename.endsWith(".mp4"), true);
}

// Сценарий 2: везде только фрагменты => честный nofile, мусора нет
{
  const { ctx, calls } = makeCtx({ text: () => FRAG_ONLY_HTML });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ZZZ/", 1, null)`, ctx);
  eq("chain frag-only nofile", { ok: r.ok, code: r.code }, { ok: false, code: "NOFILE" });
  eq("chain frag-only no downloads", calls.length, 0);
}

// Сценарий 3: прямая ссылка на цельный mp4
{
  const { ctx, calls, store } = makeCtx({ text: () => "" });
  const r = await vm.runInContext(`resolveDownload("https://cdn.test/full.mp4", 1, null)`, ctx);
  eq("chain direct ok", { ok: r.ok, note: r.note }, { ok: true, note: "direct" });
  eq("chain direct one download", calls.length, 1);
  const h = store["vl-history"] || [];
  eq("chain history saved", h.length, 1);
  eq("chain history filename", h[0] && h[0].filename.endsWith(".mp4"), true);
}

// Сценарий 4: страница пустая, но вкладка отдаёт цельный URL из DOM
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", tabCands: ["https://cdn.test/full.mp4"] });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain tab ok", { ok: r.ok, note: r.note }, { ok: true, note: "tab" });
  eq("chain tab url", calls.length === 1 && calls[0].url, "https://cdn.test/full.mp4");
}

// Сценарий 5: init-сегмент (ftyp+moov без медиа) — не качаем, честный nofile
{
  const { ctx, calls } = makeCtx({ text: () => "" });
  const r = await vm.runInContext(`resolveDownload("https://cdn.test/init.mp4", 1, null)`, ctx);
  eq("chain init nofile", { ok: r.ok, code: r.code }, { ok: false, code: "NOFILE" });
  eq("chain init no downloads", calls.length, 0);
}

// Сценарий 6: вкладка без content-script (открыта до обновления) — без падения, needPlayback
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", tabFail: true });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain no-content-script needPlayback", { ok: r.ok, needPlayback: r.needPlayback }, { ok: false, needPlayback: true });
  eq("chain no-content-script no downloads", calls.length, 0);
}

// Сценарий 7: помощник поднят — качаем через него первым делом
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", helper: "up" });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain helper ok", { ok: r.ok, note: r.note }, { ok: true, note: "helper" });
  eq("chain helper url", calls.length === 1 && calls[0].url, "http://127.0.0.1:8765/file/v.mp4");
}

// Сценарий 8: помощник упал — откат на встроенную цепочку
{
  const { ctx, calls } = makeCtx({ text: () => IG_HTML, helper: "up-fail" });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain helper-fail fallback", { ok: r.ok, note: r.note }, { ok: true, note: "page" });
  eq("chain helper-fail url", calls.length === 1 && calls[0].url, "https://cdn.test/full.mp4?x=1");
}

// Сценарий 9: помощник упал и цепочка пуста — показываем ошибку помощника, а не generic
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", helper: "up-fail" });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain helper-err surfaced", r.ok, false);
  eq("chain helper-err code", { code: r.code, detail: String(r.detail || "") }, { code: "HELPER_FAIL", detail: "nope" });
  eq("chain helper-err no downloads", calls.length, 0);
}

// Сценарий 10: журнал — DEL_FILE чистит запись, CLEAR_HIST чистит всё
{
  const { ctx, calls, store, send } = makeCtx({ text: () => "" });
  await vm.runInContext(`resolveDownload("https://cdn.test/full.mp4", 1, null)`, ctx);
  eq("chain hist has entry", (store["vl-history"] || []).length, 1);
  const del = await send({ type: "DEL_FILE", id: 7 });
  eq("chain del ok", del && del.ok, true);
  eq("chain del cleared", (store["vl-history"] || []).length, 0);
  await vm.runInContext(`resolveDownload("https://cdn.test/full.mp4", 1, null)`, ctx);
  eq("chain hist re-added", (store["vl-history"] || []).length, 1);
  const clr = await send({ type: "CLEAR_HIST" });
  eq("chain clear ok", clr && clr.ok, true);
  eq("chain clear emptied", (store["vl-history"] || []).length, 0);
  eq("chain downloads happened", calls.length, 2);
}

// Сценарий 10: Instagram API отдаёт video_versions — качаем через api
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", api: true });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/ABC123/", 1, null)`, ctx);
  eq("chain ig-api ok", { ok: r.ok, note: r.note }, { ok: true, note: "api" });
  eq("chain ig-api url", calls.length === 1 && calls[0].url, "https://cdn.test/full.mp4");
}

// Сценарий 11: og:audio — качаем mp3
{
  const html = `<html><head><meta property="og:audio" content="https://cs.test/track.mp3"></head></html>`;
  const { ctx, calls } = makeCtx({ text: () => html });
  const r = await vm.runInContext(`resolveDownload("https://music.example/track-1", 1, null)`, ctx);
  eq("chain audio ok", { ok: r.ok, note: r.note }, { ok: true, note: "og:video" });
  eq("chain audio url", calls.length === 1 && calls[0].url, "https://cs.test/track.mp3");
}

// Сценарий 12: гифка из вкладки — пропускаем, закачек нет
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", tabCands: ["https://x.test/a.gif"] });
  const r = await vm.runInContext(`resolveDownload("https://music.example/track-2", 1, null)`, ctx);
  eq("chain gif skipped", { ok: r.ok, needPlayback: r.needPlayback }, { ok: false, needPlayback: true });
  eq("chain gif no downloads", calls.length, 0);
}

// Сценарий 13: audio_url c wav (Suno) — качаем как есть, note audio
{
  const html = `<html><body><script>{"audio_url":"https:\\/\\/cdn1.suno.ai\\/song.wav"}</script></body></html>`;
  const { ctx, calls } = makeCtx({ text: () => html });
  const r = await vm.runInContext(`resolveDownload("https://suno.com/song/abc123", 1, null)`, ctx);
  eq("chain suno ok", { ok: r.ok, note: r.note }, { ok: true, note: "audio" });
  eq("chain suno url", calls.length === 1 && calls[0].url, "https://cdn1.suno.ai/song.wav");
  eq("chain suno filename", calls.length === 1 && calls[0].filename.endsWith(".wav"), true);
}

// Сценарий 11: data:-URL из страницы отклоняется, закачек нет
{
  const { ctx, calls, send } = makeCtx({ text: () => "" });
  const r = await send({ type: "DOWNLOAD", url: "data:text/html,<script>alert(1)</script>", title: "x" });
  eq("chain data-url blocked", r.ok, false);
  eq("chain data-url no downloads", calls.length, 0);
}

// Сценарий 12: javascript:-ссылка во вставке отклоняется
{
  const { ctx, calls } = makeCtx({ text: () => "" });
  const r = await vm.runInContext(`resolveDownload("javascript:alert(1)", 1, null)`, ctx);
  eq("chain js-url blocked", r.ok, false);
  eq("chain js-url no downloads", calls.length, 0);
}

// Сценарий 13: помощник вернул путь с traversal (/file/../../etc/passwd) — отклоняем, 0 закачек
{
  const { ctx, calls } = makeCtx({ text: () => "<html></html>", helper: "up-traversal" });
  const r = await vm.runInContext(`resolveDownload("https://www.instagram.com/reel/TRAV/", 1, null)`, ctx);
  eq("chain helper traversal blocked", r.ok, false);
  eq("chain helper traversal no downloads", calls.length, 0);
}

// Сценарий 14: CANCEL при пустом состоянии возвращает ok:false, а после перезапуска SW восстанавливает и отменяет vl-active-dl
{
  const { send, store } = makeCtx({ text: () => "" });
  const cIdle = await send({ type: "CANCEL" });
  eq("chain cancel idle false", cIdle && cIdle.ok, false);
  store["vl-active-dl"] = { id: 7, filename: "clip.mp4" };
  const cActive = await send({ type: "CANCEL" });
  eq("chain cancel recovered ok", cActive && cActive.ok, true);
  eq("chain cancel cleared active-dl", store["vl-active-dl"], null);
  const st = await send({ type: "GET_STATUS", tabId: 1 });
  eq("chain status after cancel idle", st && st.busy, false);
}

// Сценарий 15: SET_SETTINGS (папка задана вручную) -> сохраняет в выбранную папку без повторного окна Проводника
{
  const { ctx, calls, send } = makeCtx({ text: () => "" });
  const saved = await send({ type: "SET_SETTINGS", folder: "../MyVideos/Reels", saveAs: true });
  eq("chain settings saved", saved, { ok: true, folder: "MyVideos/Reels", saveAs: true });
  const got = await send({ type: "GET_SETTINGS" });
  eq("chain settings get", got, { folder: "MyVideos/Reels", saveAs: true });
  await vm.runInContext(`resolveDownload("https://cdn.test/full.mp4", 1, null)`, ctx);
  eq("chain download uses folder", calls.length === 1 && calls[0].filename.startsWith("MyVideos/Reels/"), true);
  eq("chain download skips saveAs when folder set", calls.length === 1 && calls[0].saveAs, false);
}

// Сценарий 15b: SET_SETTINGS (ручной режим включён, но папка пустая) -> открывает Проводник (saveAs: true)
{
  const { ctx, calls, send } = makeCtx({ text: () => "" });
  await send({ type: "SET_SETTINGS", folder: "", saveAs: true });
  await vm.runInContext(`resolveDownload("https://cdn.test/ask.mp4", 1, null)`, ctx);
  eq("chain download uses saveAs when folder empty", calls.length === 1 && calls[0].saveAs, true);
}

// Сценарий 16: при выключенном тумблере saveAs папка сбрасывается на «Загрузки» по умолчанию
{
  const { ctx, calls, send } = makeCtx({ text: () => "" });
  await send({ type: "SET_SETTINGS", folder: "CustomDir", saveAs: true });
  const reset = await send({ type: "SET_SETTINGS", folder: "CustomDir", saveAs: false });
  eq("chain settings off clears folder", reset, { ok: true, folder: "", saveAs: false });
  await vm.runInContext(`resolveDownload("https://cdn.test/default.mp4", 1, null)`, ctx);
  eq("chain default download no subfolder", calls.length === 1 && !calls[0].filename.includes("/"), true);
  eq("chain default download saveAs false", calls.length === 1 && calls[0].saveAs, false);
}

// Сценарий 17: протухший downloadId (удалён из браузера) не вызывает chrome.downloads.show / removeFile / erase (защита от Invalid downloadId)
{
  const { send, store, dlOps } = makeCtx({ text: () => "" });
  store["vl-history"] = [{ filename: "ghost.mp4", url: "https://cdn.test/ghost.mp4", at: Date.now(), downloadId: 999, state: "done" }];
  const sh = await send({ type: "SHOW", id: 999 });
  eq("chain show stale returns false", sh && sh.ok, false);
  eq("chain show stale marks stale", sh && sh.stale, true);
  eq("chain show stale did not call downloads.show", dlOps.length, 0);
  eq("chain show stale pruned history", (store["vl-history"] || []).length, 0);

  store["vl-history"] = [{ filename: "ghost2.mp4", url: "https://cdn.test/ghost2.mp4", at: Date.now(), downloadId: 998, state: "done" }];
  const del = await send({ type: "DEL_FILE", id: 998 });
  eq("chain del stale ok", del && del.ok, true);
  eq("chain del stale did not call removeFile/erase", dlOps.length, 0);
  eq("chain del stale pruned history", (store["vl-history"] || []).length, 0);
}

// Сценарий 18: изоляция сообщений (VL-10/VL-17) — отказ при sender.id === undefined и от sender.tab на привилегированных командах
{
  const { send, store, dlOps } = makeCtx({ text: () => "" });
  const noId = await send({ type: "SET_SETTINGS", folder: "Hack", saveAs: true }, {});
  eq("chain missing sender.id rejected", noId && noId.ok, false);
  eq("chain missing sender.id did not modify store", store["vl-dl-folder"], undefined);

  const tabSender = { id: "test-ext-id", tab: { id: 1 } };
  for (const t of ["SET_SETTINGS", "CLEAR_HIST", "DEL_FILE", "SHOW", "SET_AUTO", "CHECK_UPDATE", "RESOLVE_DOWNLOAD", "DOWNLOAD", "CANCEL"]) {
    const r = await send({ type: t, id: 7, url: "https://cdn.test/full.mp4", folder: "Evil", saveAs: true, value: true }, tabSender);
    eq(`chain privileged ${t} blocked from tab`, r && r.ok, false);
  }
  eq("chain privileged blocked no dlOps", dlOps.length, 0);

  const addPage = await send({ type: "ADD_PAGE_VIDEOS", items: [{ url: "https://cdn.test/full.mp4", title: "ok" }] }, tabSender);
  eq("chain ADD_PAGE_VIDEOS allowed from tab", addPage && addPage.ok, true);
  const vidPlay = await send({ type: "VIDEO_PLAYING", cands: ["https://cdn.test/full.mp4"], duration: 10 }, tabSender);
  eq("chain VIDEO_PLAYING allowed from tab", vidPlay && vidPlay.ok, true);
}

// Сценарий 19: редирект fetch на приватный адрес (127.0.0.1) блокируется в fetchWithTimeout
{
  const { ctx } = makeCtx({ text: () => "" });
  ctx.fetch = async () => ({
    ok: true,
    status: 200,
    url: "http://127.0.0.1:8080/internal",
    headers: { get: () => "text/html" },
    body: { cancel: async () => {} },
    text: async () => "secret",
    arrayBuffer: async () => new Uint8Array(0).buffer,
  });
  let threw = false;
  try {
    await vm.runInContext(`fetchWithTimeout("https://cdn.test/start", {}, 5000, null)`, ctx);
  } catch (e) {
    threw = /blocked redirect url/i.test(String(e && e.message));
  }
  eq("chain redirect to 127.0.0.1 blocked", threw, true);
}

console.log(`\nCHAIN pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
