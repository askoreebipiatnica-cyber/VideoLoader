<a id="ru"></a>
<div align="center">
  <img src="docs/logo.png" width="56" height="56" alt="VideoLoader" />
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/title-ru-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/title-ru-light.svg" />
    <img src="docs/title-ru-light.svg" alt="VideoLoader 5.0.0 — Расширение для браузера: качай видео одной кнопкой" width="700" />
  </picture>
  <p>
    <strong>🇷🇺 <a href="#ru">Русский</a> · 🇬🇧 <a href="#en">English</a></strong>
  </p>
</div>

> 🧩 **Это расширение для браузера** (Chrome / Edge / Firefox / Opera / Яндекс / Brave / Vivaldi), а не отдельная программа: ставится за минуту, ничего не пишет в систему.

Бесплатное расширение с открытым кодом. Без регистрации, без водяных знаков. Работает на Windows, macOS и Linux.

<div align="center">
  <p>🌐 <strong>Промо-сайт с живым демо:</strong> <a href="https://askoreebipiatnica-cyber.github.io/VideoLoader/">https://askoreebipiatnica-cyber.github.io/VideoLoader/</a></p>
  <img src="docs/demo.gif" alt="Демо: скачивание видео в VideoLoader 5.0.0" width="448" />
</div>

## ❤️ Поддержать
Если расширение экономит время — [поддержи разработку ♥](https://pay.cloudtips.ru/p/ac545b44).

## Что умеет
- 🎯 **Одна кнопка-шайба + кнопка `URL`** — вставь ссылку вручную или нажми **URL** (подхватит адрес активной вкладки или буфера обмена), затем нажми круглую кнопку скачивания.
- 🎵 **Suno WAV / MP3**: прямая ссылка на трек Suno — качаем WAV/MP3 как есть. `og:audio` парсится автоматически.
- ⚙️ **Настройки (2 пункта)**: выбор папки для скачивания (подпапка в Загрузках или выбор папки вручную) + кнопка проверки обновлений релизов на GitHub.
- 🌍 **6 языков**: русский, English, Deutsch, 中文, қазақша, 한국어 — переключатель в окне, по умолчанию язык браузера.
- 🧠 **Сам ищет цельный файл**: помощник → прямой MP4 → данные открытой вкладки → `og:video` → `video_url` → Instagram API → TikTok → embed. Мусор не сохраняет — скажет честно.
- ⚡ **Авто-сохранение** (по умолчанию выкл): смотришь видео — файл сам падает в загрузки. Мелочь и анимации пропускаются.
- 🛑 **Единый блок загрузки и журнала**: во время скачивания видна карточка прогресса с отменой `×`, после завершения — список последних 7 файлов («Показать» открывает в папке, ✕ удаляет с диска).
- 🌗 **Тактильный софт-неоморфизм (v5.0.0)**: светлая (матовый тёплый пластик) / тёмная (матовый графит) / как в системе.
- 🖥️ **Локальный помощник** (yt-dlp): Windows — `helper\run-helper.bat`, macOS/Linux — `helper/run-helper.sh` (нужны node и yt-dlp в PATH). Подробности ниже.
- 🧩 **Браузеры**: Chrome, Edge, Brave, Vivaldi, Opera, Яндекс, Firefox (MV3). **ОС**: Windows, macOS, Linux.

## Установка за 1 минуту

**Вариант А — ZIP (проще):**
1. Скачай [`videoloader.zip`](https://github.com/askoreebipiatnica-cyber/VideoLoader/releases/latest/download/videoloader.zip) из раздела [Releases](https://github.com/askoreebipiatnica-cyber/VideoLoader/releases/latest) (или актуальный архив через **Code → Download ZIP**: [`main.zip`](https://github.com/askoreebipiatnica-cyber/VideoLoader/archive/refs/heads/main.zip)) и распакуй.
2. Открой `chrome://extensions/` → включи **«Режим разработчика»**.
3. **«Загрузить распакованное расширение»** → выбери папку `videoloader` (или распакованную папку `VideoLoader-main`).
4. Закрепи иконку на панели. Готово.

**Вариант Б — через командную строку:**
```powershell
git clone https://github.com/askoreebipiatnica-cyber/VideoLoader.git
```
Дальше шаги 2–4 из варианта А с папкой из клона.

Без помощника тоже работает: включи **«Авто-сохранение»**, открой видео, нажми Play — файл сохранится сам.

## Локальный помощник
Сервер на твоей машине (Node + yt-dlp), только `127.0.0.1`. Сначала поставь сам yt-dlp:
- Windows: скачай `yt-dlp.exe` с https://github.com/yt-dlp/yt-dlp/releases в папку расширения (рядом с `manifest.json`), проверь контрольную сумму SHA-256 по официальному файлу `SHA2-256SUMS` (`Get-FileHash .\yt-dlp.exe -Algorithm SHA256`), **не коммить бинарник в репозиторий** и запусти `helper/run-helper.bat`.
- macOS/Linux: установи yt-dlp в PATH (`brew install yt-dlp` или через pip), затем `chmod +x helper/run-helper.sh && ./helper/run-helper.sh`.
- По умолчанию работает **без чтения кук браузера**. Чтобы разрешить доступ к кукам (для приватных постов), явно задай `VL_COOKIES_BROWSER` (`chrome`, `edge`, `firefox`, `brave`, `opera` или `vivaldi`). Дополнительно поддерживаются `VL_HELPER_TOKEN` (Bearer-токен) и `VL_ALLOWED_ORIGINS` (белый список Origin через запятую). Подробнее — в [`PRIVACY.md`](PRIVACY.md).
- Не запущен — расширение молча идёт по встроенной цепочке.
- Готовое складывается в `helper/out`, чистка каждые 30 минут (файлы старше часа и квота `VL_MAX_OUT_MB`, по умолчанию 2048 МБ).

## Установка в Firefox
`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → выбери `manifest.json` из папки. Работает до перезапуска браузера (без подписи Mozilla иначе нельзя).

## Честные ограничения
- Качается только цельный MP4/WEBM. Нет цельного файла — расширение так и скажет, битый файл не подсунет.
- HLS (`.m3u8`) / DASH (`.mpd`) — плейлисты, а не видео.
- YouTube в топ-качестве отдаёт только DASH — забирается то, что отдаётся цельным.
- Сайты меняют разметку — лечится обновлением.

## Для разработчиков
```powershell
node --check background.js popup.js content.js parser.js helper/server.js server.js
node --test server.test.mjs test/helper.test.mjs  # 14 server & helper security tests
node test/run.mjs                                 # 140 parser & manifest unit tests
node test/chain.mjs                               # 78 end-to-end chain tests
node test/i18n.mjs                                # 23 locale completeness tests
```
Иконки: `scripts/make-icons.ps1`. Пересъёмка демо-GIF из актуальной вёрстки: `node scripts/record-demo-gif.mjs`. Версия — в `manifest.json` (`5.0.0`), в окне отображается сама.

---

<a id="en"></a>
<div align="center">
  <img src="docs/logo.png" width="56" height="56" alt="VideoLoader" />
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/title-en-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/title-en-light.svg" />
    <img src="docs/title-en-light.svg" alt="VideoLoader 5.0.0 — Browser extension: one-click video downloader" width="700" />
  </picture>
  <p>
    <strong>🇷🇺 <a href="#ru">Русский</a> · 🇬🇧 <a href="#en">English</a></strong>
  </p>
</div>

> 🧩 **This is a browser extension** (Chrome / Edge / Firefox / Opera / Yandex / Brave / Vivaldi), not a standalone program: installs in a minute, writes nothing to the system.

Free open-source extension. No sign-up, no watermarks. Works on Windows, macOS and Linux.

<div align="center">
  <p>🌐 <strong>Promo website with live demo:</strong> <a href="https://askoreebipiatnica-cyber.github.io/VideoLoader/">https://askoreebipiatnica-cyber.github.io/VideoLoader/</a></p>
  <img src="docs/demo-en.gif" alt="Demo: downloading a video in VideoLoader 5.0.0" width="448" />
</div>

## ❤️ Support
If the extension saves you time — [support development ♥](https://pay.cloudtips.ru/p/ac545b44).

## Features
- 🎯 **One download puck + `URL` button** — paste a link or click **URL** (grabs the active tab or clipboard link), then press the round download puck.
- 🎵 **Suno WAV / MP3**: direct Suno track link — downloads WAV/MP3 as-is. `og:audio` parsed automatically.
- ⚙️ **Settings (2 options)**: choose download folder (subfolder inside Downloads or “Ask where to save”) + one-click GitHub release update checker.
- 🌍 **6 languages**: русский, English, Deutsch, 中文, қазақша, 한국어 — switcher in the popup, browser language by default.
- 🧠 **Finds the whole file itself**: helper → direct MP4 → open tab data → `og:video` → `video_url` → Instagram API → TikTok → embed. Junk is never saved — it tells you straight.
- ⚡ **Auto-save** (off by default): watch a video — the file saves itself. Trivia and animations are skipped.
- 🛑 **Unified progress & history well**: displays live progress card with `×` cancel during downloads, then reveals the last 7 downloaded files (“Show” opens folder, ✕ deletes from disk).
- 🌗 **Tactile Soft-Neumorphism (v5.0.0)**: light (warm matte plastic) / dark (matte graphite) / system theme.
- 🖥️ **Local helper** (yt-dlp): Windows — `helper\run-helper.bat`, macOS/Linux — `helper/run-helper.sh` (needs node and yt-dlp in PATH). Details below.
- 🧩 **Browsers**: Chrome, Edge, Brave, Vivaldi, Opera, Yandex, Firefox (MV3). **OS**: Windows, macOS, Linux.

## 1-minute install

**Option A — ZIP (easiest):**
1. Download [`videoloader.zip`](https://github.com/askoreebipiatnica-cyber/VideoLoader/releases/latest/download/videoloader.zip) from [Releases](https://github.com/askoreebipiatnica-cyber/VideoLoader/releases/latest) (or the latest archive via **Code → Download ZIP**: [`main.zip`](https://github.com/askoreebipiatnica-cyber/VideoLoader/archive/refs/heads/main.zip)) and unpack it.
2. Open `chrome://extensions/` → enable **Developer mode**.
3. **Load unpacked** → pick the `videoloader` folder (or unpacked `VideoLoader-main` folder).
4. Pin the icon. Done.

**Option B — command line:**
```powershell
git clone https://github.com/askoreebipiatnica-cyber/VideoLoader.git
```
Then steps 2–4 from option A with the cloned folder.

Without the helper it also works: enable **Auto-save**, open the video, press Play — the file saves itself.

## Local helper
A server on your machine (Node + yt-dlp), `127.0.0.1` only. Install yt-dlp first:
- Windows: download `yt-dlp.exe` from https://github.com/yt-dlp/yt-dlp/releases into the extension folder (next to `manifest.json`), verify its SHA-256 checksum against the official `SHA2-256SUMS` (`Get-FileHash .\yt-dlp.exe -Algorithm SHA256`), **do not commit the binary**, then run `helper/run-helper.bat`.
- macOS/Linux: install yt-dlp into PATH (`brew install yt-dlp` or via pip), then `chmod +x helper/run-helper.sh && ./helper/run-helper.sh`.
- Browser cookies are **disabled by default**. To opt in (for private posts), explicitly set `VL_COOKIES_BROWSER` (`chrome`, `edge`, `firefox`, `brave`, `opera`, or `vivaldi`). Optional `VL_HELPER_TOKEN` (Bearer auth) and `VL_ALLOWED_ORIGINS` (comma-separated origin allowlist) are also supported. See [`PRIVACY.md`](PRIVACY.md).
- Not running — the extension silently falls back to the built-in chain.
- Finished files go to `helper/out`, swept every 30 minutes (files older than an hour and `VL_MAX_OUT_MB` quota, 2048 MB by default).

## Firefox install
`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick `manifest.json` from the folder. Works until browser restart (no other way without Mozilla signing).

## Honest limits
- Only whole MP4/WEBM files. No whole file — it says so, never a broken file.
- HLS (`.m3u8`) / DASH (`.mpd`) are playlists, not video.
- Top-quality YouTube is DASH-only — grabs whatever is served whole.
- Sites change markup — fixed by updating.

## For developers
```powershell
node --check background.js popup.js content.js parser.js helper/server.js server.js
node --test server.test.mjs test/helper.test.mjs  # 14 server & helper security tests
node test/run.mjs                                 # 140 parser & manifest unit tests
node test/chain.mjs                               # 78 end-to-end chain tests
node test/i18n.mjs                                # 23 locale completeness tests
```
Icons: `scripts/make-icons.ps1`. Re-record demo GIF from live UI: `node scripts/record-demo-gif.mjs`. Version lives in `manifest.json` (`5.0.0`), shown in the popup automatically.
