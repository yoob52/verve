import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { ShareStore } from "../src/store.js";
import { isShareId, newShareId } from "../src/ids.js";

const TOKEN = "test-token-0123456789abcdef";
const auth = { Authorization: `Bearer ${TOKEN}` };
const faviconLink = '<link rel="icon" type="image/svg+xml" href="/assets/verve.svg">';

const dirs: string[] = [];

async function setup(env: Record<string, string> = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "verve-"));
  dirs.push(dir);
  const config = loadConfig({ VERVE_API_TOKEN: TOKEN, VERVE_DATA_DIR: dir, VERVE_PUBLIC_URL: "http://share.test", ...env });
  const store = new ShareStore(config.dataDir);
  await store.init();
  return { app: createApp(config, store), store };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("ids", () => {
  it("generates 24-char base62 ids", () => {
    const ids = new Set(Array.from({ length: 2000 }, newShareId));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(isShareId(id)).toBe(true);
  });
});

describe("config", () => {
  it("refuses to start without a token", () => {
    expect(() => loadConfig({})).toThrow(/VERVE_API_TOKEN/);
    expect(() => loadConfig({ VERVE_API_TOKEN: "short" })).toThrow(/16/);
  });
});

describe("favicon", () => {
  it("serves the SVG with nosniff and a restrictive policy", async () => {
    const { app } = await setup();
    const icon = await request(app).get("/assets/verve.svg")
      .expect(200)
      .expect("Content-Type", "image/svg+xml")
      .expect("X-Content-Type-Options", "nosniff")
      .expect("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    expect(icon.body.toString()).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  });

  it("links the favicon on home, admin and not-found pages", async () => {
    const { app } = await setup();
    for (const [url, status] of [["/", 200], ["/admin", 200], ["/share/missing", 404]] as const) {
      const page = await request(app).get(url).expect(status);
      expect(page.text).toContain(faviconLink);
      expect(page.headers["content-security-policy"]).toContain("img-src 'self'");
    }
  });
});

describe("api", () => {
  let app: Awaited<ReturnType<typeof setup>>["app"];
  beforeEach(async () => {
    ({ app } = await setup());
  });

  it("requires the token", async () => {
    await request(app).get("/api/shares").expect(401);
    await request(app).get("/api/shares").set("Authorization", "Bearer wrong").expect(401);
    await request(app).post("/api/shares").send({ content: "x", filename: "a.md" }).expect(401);
    await request(app).post("/mcp").send({}).expect(401);
  });

  it("uploads markdown and renders it with raw HTML escaped", async () => {
    const res = await request(app)
      .post("/api/shares")
      .set(auth)
      .send({ content: "# Hello\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n```js\nconst a = 1;\n```", filename: "note.md" })
      .expect(201);
    expect(res.body.title).toBe("Hello");
    expect(res.body.kind).toBe("markdown");
    expect(res.body.url).toMatch(/^http:\/\/share\.test\/share\/[A-Za-z0-9]{24}$/);

    const page = await request(app).get(`/share/${res.body.id}`).expect(200);
    expect(page.text).toContain(faviconLink);
    expect(page.headers["content-security-policy"]).toContain("img-src 'self'");
    expect(page.text).toContain("<h1>Hello</h1>");
    expect(page.text).not.toContain("<script>alert(1)</script>");
    expect(page.text).toContain("&lt;script&gt;");
    expect(page.text).not.toContain('href="javascript:');
    expect(page.text).toContain("hljs-keyword");
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(page.headers["content-security-policy"]).not.toContain("script-src");
    expect(page.headers["x-robots-tag"]).toContain("noindex");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");

    const raw = await request(app).get(`/share/${res.body.id}/raw`).expect(200);
    expect(raw.headers["content-type"]).toMatch(/^text\/plain/);
  });

  it("serves HTML only inside a sandbox without same-origin", async () => {
    const html = "<html><head><title>Report</title></head><body><script>document.cookie</script></body></html>";
    const res = await request(app).post("/api/shares").set(auth).send({ content: html, filename: "r.html" }).expect(201);
    expect(res.body.title).toBe("Report");

    const page = await request(app).get(`/share/${res.body.id}`).expect(200);
    expect(page.text).toMatch(/<iframe[^>]+sandbox="allow-scripts[^"]*"/);
    expect(page.text).not.toContain("allow-same-origin");
    expect(page.text).not.toContain("document.cookie");
    expect(page.text).toContain(`src="/share/${res.body.id}/raw"`);

    const raw = await request(app).get(`/share/${res.body.id}/raw`).expect(200);
    const csp = raw.headers["content-security-policy"];
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).not.toContain("allow-top-navigation");
    expect(csp).not.toContain("allow-forms");
    expect(csp).not.toContain("allow-popups-to-escape-sandbox");
    expect(page.text).not.toContain("allow-popups-to-escape-sandbox");
    expect(page.text).toContain('allow="fullscreen"');
    expect(raw.headers["permissions-policy"]).toContain("camera=()");
    expect(raw.headers["permissions-policy"]).toContain("clipboard-write=()");
    expect(raw.headers["x-content-type-options"]).toBe("nosniff");

    const top = await request(app).get(`/share/${res.body.id}/raw`).set("Sec-Fetch-Dest", "document").expect(302);
    expect(top.headers.location).toBe(`/share/${res.body.id}`);
    await request(app).get(`/share/${res.body.id}/raw`).set("Sec-Fetch-Dest", "iframe").expect(200);
  });

  it("can disable scripts in HTML", async () => {
    const { app } = await setup({ VERVE_HTML_ALLOW_SCRIPTS: "false" });
    const res = await request(app).post("/api/shares").set(auth).send({ content: "<p>x</p>", filename: "a.html" }).expect(201);
    const raw = await request(app).get(`/share/${res.body.id}/raw`).expect(200);
    expect(raw.headers["content-security-policy"]).not.toContain("allow-scripts");
  });

  it("treats svg as sandboxed and unknown types as downloads", async () => {
    const svg = await request(app).post("/api/shares").set(auth)
      .attach("file", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "x.svg").expect(201);
    const raw = await request(app).get(`/share/${svg.body.id}/raw`).expect(200);
    expect(raw.headers["content-security-policy"]).toMatch(/^sandbox;/);

    const bin = await request(app).post("/api/shares").set(auth)
      .attach("file", Buffer.from("MZ"), { filename: "evil.exe", contentType: "text/html" }).expect(201);
    expect(bin.body.kind).toBe("file");
    const rawBin = await request(app).get(`/share/${bin.body.id}/raw`).expect(200);
    expect(rawBin.headers["content-type"]).toBe("application/octet-stream");
    expect(rawBin.headers["content-disposition"]).toMatch(/^attachment/);
  });

  it("keeps subsecond lifetimes as expiring", async () => {
    const res = await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_in: 0.5 }).expect(201);
    expect(res.body.expires_at).toBeTruthy();
  });

  it("keeps UTF-8 multipart filenames", async () => {
    const res = await request(app).post("/api/shares").set(auth).attach("file", Buffer.from("x"), "报告.txt").expect(201);
    expect(res.body.filename).toBe("报告.txt");
  });

  it("rejects oversized multipart fields", async () => {
    await request(app).post("/api/shares").set(auth).field("title", "x".repeat(70 * 1024)).attach("file", Buffer.from("x"), "a.txt").expect(400);
  });

  it("sanitizes filenames", async () => {
    const res = await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "../../etc/passwd.txt" }).expect(201);
    expect(res.body.filename).toBe("passwd.txt");
  });

  it("lists, updates and deletes", async () => {
    const a = await request(app).post("/api/shares").set(auth).send({ content: "# A", filename: "a.md" }).expect(201);
    await request(app).post("/api/shares").set(auth).send({ content: "# B", filename: "b.md" }).expect(201);
    const list = await request(app).get("/api/shares").set(auth).expect(200);
    expect(list.body.total).toBe(2);

    const upd = await request(app).put(`/api/shares/${a.body.id}`).set(auth).send({ content: "# A2" }).expect(200);
    expect(upd.body.url).toBe(a.body.url);
    expect(upd.body.title).toBe("A");
    const page = await request(app).get(`/share/${a.body.id}`).expect(200);
    expect(page.text).toContain("A2");

    await request(app).delete(`/api/shares/${a.body.id}`).set(auth).expect(200);
    await request(app).get(`/share/${a.body.id}`).expect(404);
    await request(app).delete(`/api/shares/${a.body.id}`).set(auth).expect(404);
  });

  it("expires shares", async () => {
    const res = await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_in: 1 }).expect(201);
    expect(res.body.expires_at).toBeTruthy();
    await new Promise((r) => setTimeout(r, 1100));
    await request(app).get(`/share/${res.body.id}`).expect(404);
  });

  it("rejects bad ids and oversize uploads", async () => {
    await request(app).get("/share/short").expect(404);
    await request(app).get("/share/..%2F..%2Fetc").expect(404);
    const { app: small } = await setup({ VERVE_MAX_UPLOAD_MB: "0.001" });
    await request(small).post("/api/shares").set(auth).attach("file", Buffer.alloc(5000), "big.txt").expect(413);
    await request(small).post("/api/shares").set(auth).send({ content: "x".repeat(5000), filename: "big.txt" }).expect(413);
  });
});

describe("separate content domain", () => {
  it("serves user HTML only from the content host", async () => {
    const { app } = await setup({ VERVE_CONTENT_URL: "http://usercontent.test" });
    const res = await request(app).post("/api/shares").set("Host", "share.test").set(auth)
      .send({ content: "<p>x</p>", filename: "a.html" }).expect(201);
    const page = await request(app).get(`/share/${res.body.id}`).set("Host", "share.test").expect(200);
    expect(page.text).toContain(`src="http://usercontent.test/share/${res.body.id}/raw"`);
    expect(page.headers["content-security-policy"]).toContain("frame-src http://usercontent.test");

    await request(app).get(`/share/${res.body.id}/raw`).set("Host", "share.test").expect(302);
    await request(app).get(`/share/${res.body.id}/raw`).set("Host", "usercontent.test").expect(200);
    await request(app).get("/admin").set("Host", "usercontent.test").expect(404);
    await request(app).get("/assets/verve.svg").set("Host", "usercontent.test").expect(404);
    await request(app).get("/api/shares").set("Host", "usercontent.test").set(auth).expect(404);
  });
});

describe("remote mcp", () => {
  it("lists tools and uploads", async () => {
    const { app } = await setup();
    const headers = { ...auth, Accept: "application/json, text/event-stream" };
    const init = await request(app).post("/mcp").set(headers).send({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    }).expect(200);
    expect(init.body.result.serverInfo.name).toBe("verve");

    const tools = await request(app).post("/mcp").set(headers).send({ jsonrpc: "2.0", id: 2, method: "tools/list" }).expect(200);
    expect(tools.body.result.tools.map((t: { name: string }) => t.name).sort())
      .toEqual(["delete_share", "list_shares", "update_share", "upload_content"]);

    const up = await request(app).post("/mcp").set(headers).send({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "upload_content", arguments: { content: "# From agent", filename: "agent.md" } },
    }).expect(200);
    const share = up.body.result.structuredContent;
    expect(share.url).toMatch(/\/share\/[A-Za-z0-9]{24}$/);
    const page = await request(app).get(`/share/${share.id}`).expect(200);
    expect(page.text).toContain("From agent");

    const del = await request(app).post("/mcp").set(headers).send({
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "delete_share", arguments: { id: share.id } },
    }).expect(200);
    expect(del.body.result.isError).toBeFalsy();
    await request(app).get(`/share/${share.id}`).expect(404);
  });
});
