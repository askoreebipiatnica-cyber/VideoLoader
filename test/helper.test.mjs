import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const helper = require("../helper/server.js");

function rawRequest({ port, method = "GET", path = "/status", headers = {}, body = "" }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch { /* not json */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function withServer(opts, fn) {
  const srv = helper.createHelperServer(opts);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  try {
    await fn(port);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

test("helper rejects foreign Host header (DNS rebinding)", async () => {
  await withServer({}, async (port) => {
    const r = await rawRequest({
      port,
      method: "GET",
      path: "/status",
      headers: { Host: "evil.example:" + port },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json?.ok, false);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.equal(r.headers["access-control-allow-origin"], undefined);
  });
});

test("helper rejects web Origin and cross-site Sec-Fetch-Site", async () => {
  await withServer({}, async (port) => {
    const r1 = await rawRequest({
      port,
      method: "POST",
      path: "/download",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "https://evil.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: "https://example.com/v.mp4" }),
    });
    assert.equal(r1.status, 403);
    assert.equal(r1.json?.ok, false);

    const r2 = await rawRequest({
      port,
      method: "POST",
      path: "/download",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Sec-Fetch-Site": "cross-site",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: "https://example.com/v.mp4" }),
    });
    assert.equal(r2.status, 403);
    assert.equal(r2.json?.ok, false);
  });
});

test("helper enforces VL_ALLOWED_ORIGINS allowlist when set", async () => {
  await withServer({ allowedOrigins: ["chrome-extension://goodext123"] }, async (port) => {
    const bad = await rawRequest({
      port,
      method: "GET",
      path: "/nope",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "chrome-extension://otherext999",
      },
    });
    assert.equal(bad.status, 403);

    const good = await rawRequest({
      port,
      method: "GET",
      path: "/nope",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "chrome-extension://goodext123",
      },
    });
    assert.equal(good.status, 404);
    assert.equal(good.json?.ok, false);
  });
});

test("helper rejects non-JSON Content-Type with 415", async () => {
  await withServer({}, async (port) => {
    const r = await rawRequest({
      port,
      method: "POST",
      path: "/download",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "chrome-extension://abcdef123456",
        "Content-Type": "text/plain",
      },
      body: JSON.stringify({ url: "https://example.com/v.mp4" }),
    });
    assert.equal(r.status, 415);
    assert.equal(r.json?.ok, false);
  });
});

test("helper rejects request body > 4096 bytes with JSON 413 (UTF-8 byte-accurate)", async () => {
  await withServer({}, async (port) => {
    // 2500 Cyrillic chars = 5000 UTF-8 bytes (< 4096 UTF-16 code units!)
    const multiByteBody = JSON.stringify({ url: "https://example.com/" + "а".repeat(2500) });
    assert.ok(Buffer.byteLength(multiByteBody, "utf8") > 4096);
    assert.ok(multiByteBody.length < 4096);

    const r = await rawRequest({
      port,
      method: "POST",
      path: "/download",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "chrome-extension://abcdef123456",
        "Content-Type": "application/json; charset=utf-8",
      },
      body: multiByteBody,
    });
    assert.equal(r.status, 413);
    assert.equal(r.json?.ok, false);
    assert.match(r.headers["content-type"] || "", /^application\/json/i);
  });
});

test("helper enforces VL_HELPER_TOKEN via SHA-256 timingSafeEqual on /download and /file/", async () => {
  await withServer({ helperToken: "s3cr3t-tok" }, async (port) => {
    const noAuth = await rawRequest({
      port,
      method: "POST",
      path: "/download",
      headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/v.mp4" }),
    });
    assert.equal(noAuth.status, 401);

    const wrongFile = await rawRequest({
      port,
      method: "GET",
      path: "/file/missing.mp4",
      headers: { Host: `127.0.0.1:${port}`, Authorization: "Bearer wrong" },
    });
    assert.equal(wrongFile.status, 401);

    const okFile = await rawRequest({
      port,
      method: "GET",
      path: "/file/missing.mp4",
      headers: { Host: `127.0.0.1:${port}`, Authorization: "Bearer s3cr3t-tok" },
    });
    assert.equal(okFile.status, 404);
    assert.equal(okFile.json?.ok, false);
  });
});

test("helper blocks SSRF URLs and redirects to private IPs", async () => {
  let called = false;
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const redirectToLocal = async () => ({
    status: 302,
    headers: { get: (k) => (k.toLowerCase() === "location" ? "http://127.0.0.1:8080/secret" : null) },
  });

  await withServer(
    {
      lookupFn: publicLookup,
      fetchFn: redirectToLocal,
      runDlFn: async () => {
        called = true;
        return { ok: false, error: "should not run" };
      },
    },
    async (port) => {
      for (const badUrl of [
        "http://127.0.0.1/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::ffff:127.0.0.1]/secret",
        "http://localhost:8765/status",
        "http://10.0.0.1/internal",
        "http://192.168.1.1/router",
        "http://user:pass@example.com/v.mp4",
        "https://public.example/redirect",
      ]) {
        const r = await rawRequest({
          port,
          method: "POST",
          path: "/download",
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: "chrome-extension://abcdef123456",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ url: badUrl }),
        });
        assert.equal(r.status, 400, `expected 400 for ${badUrl}, got ${r.status}`);
        assert.equal(r.json?.ok, false);
      }
      assert.equal(called, false);
    }
  );
});

test("helper does not pass --cookies-from-browser unless VL_COOKIES_BROWSER is explicitly allowlisted", () => {
  const defaultArgs = helper.buildYtDlpArgs("https://example.com/v.mp4", "");
  assert.equal(defaultArgs.includes("--cookies-from-browser"), false);
  assert.equal(defaultArgs[defaultArgs.length - 2], "--");

  const invalidArgs = helper.buildYtDlpArgs("https://example.com/v.mp4", "evilbrowser");
  assert.equal(invalidArgs.includes("--cookies-from-browser"), false);

  const chromeArgs = helper.buildYtDlpArgs("https://example.com/v.mp4", "chrome");
  assert.equal(chromeArgs.includes("--cookies-from-browser"), true);
  assert.equal(chromeArgs[chromeArgs.indexOf("--cookies-from-browser") + 1], "chrome");

  const firefoxArgs = helper.buildYtDlpArgs("https://example.com/v.mp4", "Firefox");
  assert.equal(firefoxArgs.includes("--cookies-from-browser"), true);
  assert.equal(firefoxArgs[firefoxArgs.indexOf("--cookies-from-browser") + 1], "firefox");
});

test("helper blocks symlinks and disallowed extensions on /file/", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vl-sym-"));
  const secretFile = path.join(tmpDir, "secret.mp4");
  fs.writeFileSync(secretFile, "secret-data");

  const symName = `vl-test-link-${Date.now()}.mp4`;
  const symPath = path.join(helper.OUT, symName);
  const htmlName = `vl-test-bad-${Date.now()}.html`;
  const htmlPath = path.join(helper.OUT, htmlName);
  const svgName = `vl-test-bad-${Date.now()}.svg`;
  const svgPath = path.join(helper.OUT, svgName);

  fs.mkdirSync(helper.OUT, { recursive: true });
  fs.writeFileSync(htmlPath, "<script>alert(1)</script>");
  fs.writeFileSync(svgPath, "<svg onload=alert(1)></svg>");
  let symlinkCreated = false;
  try {
    fs.symlinkSync(secretFile, symPath);
    symlinkCreated = true;
  } catch { /* OS without symlink privilege */ }

  try {
    await withServer({}, async (port) => {
      for (const bad of [htmlName, svgName]) {
        const r = await rawRequest({
          port,
          method: "GET",
          path: `/file/${encodeURIComponent(bad)}`,
          headers: { Host: `127.0.0.1:${port}` },
        });
        assert.equal(r.status, 403, `expected 403 for ${bad}, got ${r.status}`);
        assert.equal(r.json?.ok, false);
        assert.equal(r.headers["cache-control"], "no-store");
      }

      if (symlinkCreated) {
        const rSym = await rawRequest({
          port,
          method: "GET",
          path: `/file/${encodeURIComponent(symName)}`,
          headers: { Host: `127.0.0.1:${port}` },
        });
        assert.equal(rSym.status, 403);
        assert.equal(rSym.json?.ok, false);
        assert.equal(rSym.headers["cache-control"], "no-store");
      }
    });
  } finally {
    for (const p of [symPath, htmlPath, svgPath]) {
      try { fs.unlinkSync(p); } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("helper sets Cache-Control: no-store and filename*=UTF-8'' on /file/", async () => {
  const name = `тест видео ${Date.now()}.mp4`;
  const fp = path.join(helper.OUT, name);
  fs.mkdirSync(helper.OUT, { recursive: true });
  fs.writeFileSync(fp, "mp4bytes");

  try {
    await withServer({}, async (port) => {
      const r = await rawRequest({
        port,
        method: "GET",
        path: `/file/${encodeURIComponent(name)}`,
        headers: { Host: `127.0.0.1:${port}` },
      });
      assert.equal(r.status, 200);
      assert.equal(r.headers["cache-control"], "no-store");
      assert.equal(r.headers["x-content-type-options"], "nosniff");
      assert.equal(r.headers["content-type"], "video/mp4");
      const cd = r.headers["content-disposition"] || "";
      assert.match(cd, /attachment; filename="[^"]+\.mp4"; filename\*=UTF-8''/);
      assert.ok(cd.includes(encodeURIComponent(name)));
    });
  } finally {
    try { fs.unlinkSync(fp); } catch { /* ignore */ }
  }
});

test("helper returns JSON 400 on malformed req.url", async () => {
  await withServer({}, async (port) => {
    const r = await rawRequest({
      port,
      method: "GET",
      path: "http://[::1",
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(r.status, 400);
    assert.equal(r.json?.ok, false);
    assert.equal(r.headers["cache-control"], "no-store");
  });
});

test("helper enforces disk quota deleting oldest files first", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "vl-quota-"));
  try {
    const oldFile = path.join(tmpOut, "old.mp4");
    const newFile = path.join(tmpOut, "new.mp4");
    fs.writeFileSync(oldFile, Buffer.alloc(600));
    fs.writeFileSync(newFile, Buffer.alloc(600));
    const now = Date.now() / 1000;
    fs.utimesSync(oldFile, now - 100, now - 100);
    fs.utimesSync(newFile, now - 10, now - 10);

    const res = helper.enforceOutQuota(700, tmpOut);
    assert.equal(res.deleted, 1);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(newFile), true);
  } finally {
    try { fs.rmSync(tmpOut, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
