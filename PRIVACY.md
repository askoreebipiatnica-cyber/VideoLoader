# Privacy Policy / Политика конфиденциальности — VideoLoader

**Last updated:** 2027-01-02  
**Version:** 5.0.0  
**License:** Apache-2.0

## English Summary (Chrome Web Store / Firefox Add-ons)

VideoLoader is a free, open-source browser extension that **collects zero telemetry, runs zero analytics, has no developer backend, and never sells or shares user data**.

### 1. Data Stored Locally
All preferences and history are stored exclusively on your device using `chrome.storage.local`:
- UI preferences: selected language (`vl-lang`), theme (`vl-theme`), download subfolder (`vl-dl-folder`), manual folder prompt mode (`vl-save-as`), and Auto-save toggle (`autoDownload`).
- Download history (`vl-history`): up to the last 7 downloaded filenames, URLs, timestamps, browser `downloadId`, and status. Cleared anytime with the **Clear** button.
- Optional local helper token (`vl-helper-token`), only if you manually configure one.

### 2. External Hosts & Network Requests
VideoLoader only contacts:
- **`api.github.com` / `github.com`** — only when you manually click **Check for updates** in Settings (fetches `repos/askoreebipiatnica-cyber/VideoLoader/releases/latest`).
- **`www.instagram.com`** — when you explicitly paste an Instagram link to resolve video streams (the logged-in `info` API endpoint and page HTML may include browser session cookies for Instagram only; the guest GraphQL and embed fallbacks send no cookies).
- **User-requested video/audio websites & CDNs** — only URLs you paste into the extension or media streams detected on tabs you open (HEAD/Range checks and direct fetches omit cookies for non-Instagram hosts and block local/private IP ranges).
- **`http://127.0.0.1:8765`** — optional local `yt-dlp` helper running strictly on your own machine (`127.0.0.1`). If not started, nothing is sent to it.
- **`pay.cloudtips.ru`** — only opened if you explicitly click the optional donation heart link.

### 3. Justification for `manifest.json` Permissions
- `downloads`: save resolved media files, track progress, show files in folder, and remove files on user request.
- `webRequest`: passively observe video/audio `Content-Type` headers and direct media stream URLs on pages you visit so one-click download and opt-in Auto-save can work. Nothing leaves your browser.
- `tabs`: read the active tab URL when you press the **URL** button and locate an open tab matching a pasted link.
- `storage`: persist local preferences and the 7-item download history on your device.
- `scripting`: inject `content.js` on-demand into an already-open tab when you click Download after installing or updating the extension.
- `host_permissions: ["<all_urls>"]` / `content_scripts: ["<all_urls>"]`: required to detect video/audio elements and media URLs across arbitrary user-visited sites rather than a single hardcoded domain.

### 4. Local Helper (`helper/server.js`) & Browser Cookies
- The local helper binds strictly to `127.0.0.1` and enforces `Host`, `Origin`, `Sec-Fetch-Site`, `Content-Type`, SSRF IP/redirect filtering, and optional Bearer token authentication (`VL_HELPER_TOKEN`).
- **Browser cookies are disabled by default.** The helper does **not** pass `--cookies-from-browser` to `yt-dlp` unless you explicitly opt in by setting the environment variable `VL_COOKIES_BROWSER` (allowed values: `chrome`, `edge`, `firefox`, `brave`, `opera`, `vivaldi`).

---

## Краткое описание (RU)

VideoLoader — бесплатное расширение с открытым кодом **без телеметрии, аналитики, регистрации и собственного сервера разработчика**.

- **Локальное хранение (`chrome.storage.local`):** язык, тема, папка загрузки, флаг «Авто-сохранение» (выкл. по умолчанию), необязательный токен помощника (`vl-helper-token`) и список последних 7 загрузок (удаляется кнопкой «Очистить»).
- **Внешние обращения:**
  - `api.github.com` / `github.com` — только при ручном нажатии «Проверить обновления».
  - `www.instagram.com` — только при скачивании ссылки Instagram (`credentials: "include"` используется только для авторизованного запроса к `instagram.com`, гостевой GraphQL и embed идут без кук).
  - Сайты и CDN видео/аудио по ссылкам пользователя (приватные/локальные IP блокируются; для не-Instagram хостов используется `credentials: "omit"`).
  - `http://127.0.0.1:8765` — только если вы сами запустили локальный помощник.
  - `pay.cloudtips.ru` — только по клику на иконку поддержки `♥`.
- **Права `manifest.json`:** `downloads` (сохранение/показ/удаление файлов), `webRequest` (пассивное определение видео/аудио потоков локально), `tabs` (подстановка URL вкладки по кнопке `URL`), `storage` (настройки и история на устройстве), `scripting` (подключение `content.js` к уже открытой вкладке по запросу), `<all_urls>` (работа на любых сайтах с видео).
- **Куки в локальном помощнике выключены по умолчанию.** Флаг `--cookies-from-browser` передаётся в `yt-dlp` только при явном указании переменной окружения `VL_COOKIES_BROWSER` (`chrome`, `edge`, `firefox`, `brave`, `opera`, `vivaldi`).
- По вопросам приватности обращайтесь через Issues репозитория `https://github.com/askoreebipiatnica-cyber/VideoLoader`.
