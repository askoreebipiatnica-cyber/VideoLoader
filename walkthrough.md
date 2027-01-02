# Security Summary

A full security and reliability audit was completed across the VideoLoader v5.0.0 browser extension, local helper server, and documentation site.

- **No exposed secrets or telemetry leaks**: The repository contains no private API keys, credentials, or external analytics/tracking calls. `.gitignore` now excludes `.env`, `.env.*`, `node_modules/`, `helper/out/`, and temporary browser test artifacts.
- **Helper server hardened (`helper/server.js`)**:
  - Removed duplicate authentication/rate-limit helpers and a duplicate `server.listen()` block, and implemented the missing `resolveYtdlp()` function that previously caused a runtime crash.
  - Replaced plain string token comparison with constant-time `crypto.timingSafeEqual`.
  - Enforced strict directory confinement (`path.resolve` + trailing separator check) on `/file/` downloads and sanitized `Content-Disposition` filenames against header injection.
  - Added `--` option termination before passing user URLs to `yt-dlp`, preventing flag injection via crafted URLs.
  - Added periodic cleanup of the per-IP rate-limit map and cleared the sweep interval timer on shutdown.
- **Extension message & download safety (`background.js`, `content.js`, `manifest.json`)**:
  - Verified `sender.id === chrome.runtime.id` on message handlers in `content.js` and `background.js`, and validated `tabId` bounds in `GET_STATUS`.
  - Validated helper response paths strictly against `/^\/file\/[^/\\]+$/` before initiating browser downloads.
  - Hardened `manifest.json` `content_security_policy.extension_pages` (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'`).
- **XSS prevention (`docs/index.html`, `popup.js`)**:
  - Eliminated all `innerHTML` usage in the documentation site and popup UI, rendering dynamic localized strings and SVG icons via safe DOM construction (`textContent` / `createElementNS`).
- **Permissions review (`manifest.json`)**:
  - `downloads`, `webRequest`, `tabs`, `storage`, `scripting`, and `<all_urls>` remain required for stream interception and Auto-save across arbitrary video websites; no extraneous permissions were added.

## PoC Verification

1. **Helper path traversal blocked (extension client & helper server)**:
   - *Attack input*: A malicious or compromised local helper returns `{"ok":true,"file":"/file/../../etc/passwd","filename":"passwd"}`, or a client requests `/file/..%2F..%2Fetc%2Fpasswd`.
   - *Before*: `background.js` concatenated `HELPER_URL + j.file` directly into `chrome.downloads.download()`, and `helper/server.js` lacked a resolved-path prefix check with a trailing directory separator.
   - *After*: `background.js` rejects any `j.file` not matching `/^\/file\/[^/\\]+$/` (verified by automated scenario in `test/chain.mjs`: 0 downloads triggered), and `helper/server.js` verifies `resolved.startsWith(path.resolve(OUT_DIR) + path.sep)` before serving any file.
2. **Helper URL flag injection blocked**:
   - *Attack input*: User submits a URL starting with `-` or containing option-like fragments to `/download`.
   - *Before*: `url` was passed to `yt-dlp` without `--` argument separation.
   - *After*: `helper/server.js` validates `http:`/`https:` scheme first and passes `"--", url` to `spawn(ytdlp, args)` with `shell: false`.
3. **Helper Bearer token timing leak & crash resolved**:
   - *Before*: `helper/server.js` compared tokens with `!==`, called an undefined `resolveYtdlp()`, and invoked `server.listen()` twice.
   - *After*: Token verification compares fixed-length buffers via `crypto.timingSafeEqual`, `resolveYtdlp()` resolves the binary cleanly, and a single `server.listen()` binds strictly to `127.0.0.1`.
4. **Scheme injection (`javascript:` / `data:`) rejected**:
   - *Attack input*: `DOWNLOAD` message with `url: "data:text/html,<script>alert(1)</script>"` or `resolveDownload("javascript:alert(1)")`.
   - *Verified*: Automated scenarios in `test/chain.mjs` confirm both return `{ ok: false }` with `0` downloads started.
5. **DOM injection in docs & popup prevented**:
   - *Before*: `docs/index.html` inserted localized strings using `innerHTML`.
   - *After*: All localized text updates use `textContent`, removing any HTML parsing sink.
