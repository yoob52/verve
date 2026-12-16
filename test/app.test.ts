import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { ShareStore } from "../src/store.js";
import { UserStore } from "../src/users.js";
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
  const users = new UserStore(config.dataDir);
  await users.init();
  return { app: createApp(config, store, users), store, users };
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

  it("sets an absolute expiry on upload and validates it", async () => {
    const at = new Date(Date.now() + 3600_000).toISOString();
    const res = await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_at: at }).expect(201);
    expect(res.body.expires_at).toBe(at);
    const multi = await request(app).post("/api/shares").set(auth).field("expires_at", at).attach("file", Buffer.from("x"), "a.txt").expect(201);
    expect(multi.body.expires_at).toBe(at);
    await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_at: "2000-01-01T00:00:00Z" }).expect(400);
    await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_at: "tomorrow" }).expect(400);
    await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_at: at, expires_in: 60 }).expect(400);
    await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_in: 1e12 }).expect(400);
    const zero = await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_in: "0.0" }).expect(201);
    expect(zero.body.expires_at).toBeNull();
    for (const bad of [" ", false, []]) {
      await request(app).post("/api/shares").set(auth).send({ content: "x", filename: "a.txt", expires_in: bad }).expect(400);
    }
  });

  it("changes expiry without touching content", async () => {
    const a = await request(app).post("/api/shares").set(auth).send({ content: "# Keep", filename: "a.md", expires_in: 1 }).expect(201);
    const longer = await request(app).patch(`/api/shares/${a.body.id}`).set(auth).send({ expires_in: 86400 }).expect(200);
    expect(Date.parse(longer.body.expires_at)).toBeGreaterThan(Date.now() + 86000_000);
    expect(longer.body.url).toBe(a.body.url);
    expect(longer.body.size).toBe(a.body.size);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await request(app).get(`/share/${a.body.id}`).expect(200)).text).toContain("Keep");

    const upd = await request(app).put(`/api/shares/${a.body.id}`).set(auth).send({ content: "# New" }).expect(200);
    expect(upd.body.expires_at).toBe(longer.body.expires_at);

    const never = await request(app).patch(`/api/shares/${a.body.id}`).set(auth).send({ expires_at: "never" }).expect(200);
    expect(never.body.expires_at).toBeNull();
    const renamed = await request(app).patch(`/api/shares/${a.body.id}`).set(auth).send({ title: "Renamed" }).expect(200);
    expect(renamed.body.title).toBe("Renamed");
    expect(renamed.body.expires_at).toBeNull();

    await request(app).patch(`/api/shares/${a.body.id}`).set(auth).send({}).expect(400);
    await request(app).patch(`/api/shares/${a.body.id}`).set(auth).send({ expires_at: "2000-01-01T00:00:00Z" }).expect(400);
    await request(app).patch(`/api/shares/${a.body.id}`).send({ expires_in: 60 }).expect(401);
    await request(app).patch("/api/shares/AAAAAAAAAAAAAAAAAAAAAAAA").set(auth).send({ expires_in: 60 }).expect(404);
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
      .toEqual(["delete_share", "list_shares", "set_share_expiry", "update_share", "upload_content"]);

    const up = await request(app).post("/mcp").set(headers).send({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "upload_content", arguments: { content: "# From agent", filename: "agent.md" } },
    }).expect(200);
    const share = up.body.result.structuredContent;
    expect(share.url).toMatch(/\/share\/[A-Za-z0-9]{24}$/);
    const page = await request(app).get(`/share/${share.id}`).expect(200);
    expect(page.text).toContain("From agent");

    const call = (id: number, name: string, args: Record<string, unknown>) => request(app).post("/mcp").set(headers)
      .send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }).expect(200);
    const at = new Date(Date.now() + 7200_000).toISOString();
    const set = await call(10, "set_share_expiry", { id: share.id, expires_at: at });
    expect(set.body.result.structuredContent.expires_at).toBe(at);
    const ext = await call(11, "set_share_expiry", { id: share.id, expires_in_seconds: 86400 });
    expect(Date.parse(ext.body.result.structuredContent.expires_at)).toBeGreaterThan(Date.parse(at));
    const never = await call(12, "set_share_expiry", { id: share.id, never: true });
    expect(never.body.result.structuredContent.expires_at).toBeNull();
    expect((await call(13, "set_share_expiry", { id: share.id })).body.result.isError).toBe(true);
    expect((await call(14, "set_share_expiry", { id: share.id, expires_at: "2000-01-01T00:00:00Z" })).body.result.isError).toBe(true);
    const upd = await call(15, "update_share", { id: share.id, content: "# v2", expires_in_seconds: 60 });
    expect(upd.body.result.structuredContent.expires_at).toBeTruthy();
    const timed = await call(16, "upload_content", { content: "x", filename: "t.txt", expires_at: at });
    expect(timed.body.result.structuredContent.expires_at).toBe(at);

    const del = await request(app).post("/mcp").set(headers).send({
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "delete_share", arguments: { id: share.id } },
    }).expect(200);
    expect(del.body.result.isError).toBeFalsy();
    await request(app).get(`/share/${share.id}`).expect(404);
  });
});

describe("users", () => {
  const mcpHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" });

  it("lets the admin manage users and scopes their shares to /<user>/share/<id>", async () => {
    const { app, users } = await setup();
    await request(app).post("/api/users").set(auth).send({ name: "Bad Name" }).expect(400);
    await request(app).post("/api/users").set(auth).send({ name: "admin" }).expect(400);
    const created = await request(app).post("/api/users").set(auth).send({ name: "user001" }).expect(201);
    expect(created.body.token).toMatch(/^vu_/);
    await request(app).post("/api/users").set(auth).send({ name: "user001" }).expect(409);
    const u1 = { Authorization: `Bearer ${created.body.token}` };
    const other = await request(app).post("/api/users").set(auth).send({ name: "user002" }).expect(201);
    const u2 = { Authorization: `Bearer ${other.body.token}` };

    expect((await request(app).get("/api/me").set(u1).expect(200)).body).toEqual({ admin: false, user: "user001" });
    expect((await request(app).get("/api/me").set(auth).expect(200)).body).toEqual({ admin: true, user: null });
    await request(app).get("/api/users").set(u1).expect(403);
    await request(app).post("/api/users").set(u1).send({ name: "evil" }).expect(403);

    const mine = await request(app).post("/api/shares").set(u1).send({ content: "# Mine", filename: "m.md" }).expect(201);
    expect(mine.body.url).toBe(`http://share.test/user001/share/${mine.body.id}`);
    expect(mine.body.owner).toBe("user001");
    const adminShare = await request(app).post("/api/shares").set(auth).send({ content: "# Admin", filename: "a.md" }).expect(201);
    expect(adminShare.body.url).toBe(`http://share.test/share/${adminShare.body.id}`);

    expect((await request(app).get(`/user001/share/${mine.body.id}`).expect(200)).text).toContain("Mine");
    await request(app).get(`/user001/share/${mine.body.id}/raw`).expect(200);
    await request(app).get(`/share/${mine.body.id}`).expect(404);
    await request(app).get(`/user002/share/${mine.body.id}`).expect(404);
    await request(app).get(`/user001/share/${adminShare.body.id}`).expect(404);
    await request(app).get(`/share/${adminShare.body.id}`).expect(200);

    const html = await request(app).post("/api/shares").set(u1).send({ content: "<p>x</p>", filename: "h.html" }).expect(201);
    const page = await request(app).get(`/user001/share/${html.body.id}`).expect(200);
    expect(page.text).toContain(`src="/user001/share/${html.body.id}/raw"`);
    const nav = await request(app).get(`/user001/share/${html.body.id}/raw`).set("Sec-Fetch-Dest", "document").expect(302);
    expect(nav.headers.location).toBe(`/user001/share/${html.body.id}`);

    expect((await request(app).get("/api/shares").set(u1).expect(200)).body.total).toBe(2);
    expect((await request(app).get("/api/shares").set(u2).expect(200)).body.total).toBe(0);
    expect((await request(app).get("/api/shares").set(auth).expect(200)).body.total).toBe(3);
    await request(app).get(`/api/shares/${adminShare.body.id}`).set(u1).expect(404);
    await request(app).put(`/api/shares/${mine.body.id}`).set(u2).send({ content: "x" }).expect(404);
    await request(app).patch(`/api/shares/${mine.body.id}`).set(u2).send({ expires_in: 60 }).expect(404);
    await request(app).delete(`/api/shares/${mine.body.id}`).set(u2).expect(404);
    const upd = await request(app).put(`/api/shares/${mine.body.id}`).set(auth).send({ content: "# Mine v2" }).expect(200);
    expect(upd.body.url).toBe(mine.body.url);

    const list = await request(app).get("/api/users").set(auth).expect(200);
    expect(list.body.users.find((u: { name: string }) => u.name === "user001").shares).toBe(2);

    const reset = await request(app).post("/api/users/user001/token").set(auth).expect(200);
    await request(app).get("/api/shares").set(u1).expect(401);
    await request(app).get("/api/shares").set({ Authorization: `Bearer ${reset.body.token}` }).expect(200);

    const raw = await fs.readFile(path.join((users as unknown as { file: string }).file), "utf8");
    expect(raw).not.toContain(reset.body.token);

    const del = await request(app).delete("/api/users/user001").set(auth).expect(200);
    expect(del.body.shares_deleted).toBe(2);
    await request(app).get(`/user001/share/${mine.body.id}`).expect(404);
    await request(app).get("/api/shares").set({ Authorization: `Bearer ${reset.body.token}` }).expect(401);
    await request(app).delete("/api/users/user001").set(auth).expect(404);
  });

  it("persists users across restarts", async () => {
    const { app } = await setup();
    const created = await request(app).post("/api/users").set(auth).send({ name: "keep" }).expect(201);
    const dir = dirs[dirs.length - 1];
    const config = loadConfig({ VERVE_API_TOKEN: TOKEN, VERVE_DATA_DIR: dir, VERVE_PUBLIC_URL: "http://share.test" });
    const store = new ShareStore(dir);
    await store.init();
    const users = new UserStore(dir);
    await users.init();
    const again = createApp(config, store, users);
    expect((await request(again).get("/api/me").set({ Authorization: `Bearer ${created.body.token}` }).expect(200)).body.user).toBe("keep");
  });

  it("scopes remote MCP tools to the user", async () => {
    const { app } = await setup();
    const { body } = await request(app).post("/api/users").set(auth).send({ name: "agent" }).expect(201);
    const adminShare = await request(app).post("/api/shares").set(auth).send({ content: "# Admin", filename: "a.md" }).expect(201);
    const call = (id: number, name: string, args: Record<string, unknown>) => request(app).post("/mcp").set(mcpHeaders(body.token))
      .send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }).expect(200);
    const up = await call(1, "upload_content", { content: "# Agent", filename: "x.md" });
    expect(up.body.result.structuredContent.url).toBe(`http://share.test/agent/share/${up.body.result.structuredContent.id}`);
    const list = await call(2, "list_shares", {});
    expect(list.body.result.structuredContent.shares.map((s: { id: string }) => s.id)).toEqual([up.body.result.structuredContent.id]);
    expect((await call(3, "delete_share", { id: adminShare.body.id })).body.result.isError).toBe(true);
    expect((await call(4, "update_share", { id: adminShare.body.id, content: "x" })).body.result.isError).toBe(true);
    expect((await call(5, "set_share_expiry", { id: adminShare.body.id, never: true })).body.result.isError).toBe(true);
    await request(app).get(`/share/${adminShare.body.id}`).expect(200);
  });
});
