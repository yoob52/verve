import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { timingSafeEqual, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { isExpired, type ShareMeta, type ShareStore } from "./store.js";
import { isShareId } from "./ids.js";
import { createMcpServer, shareBase, shareView } from "./mcp.js";
import { canAccess, type Principal } from "./auth.js";
import { validateUsername, type UserStore } from "./users.js";
import { BadRequest, TooLarge, parseExpiry, parseUpload } from "./upload.js";
import { FAVICON_URL, htmlSandbox, notFoundPage, renderShare } from "./render.js";
import { ADMIN_JS, adminPage, homePage } from "./admin.js";

const VIEW_CSP_BASE = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const FAVICON_FILE = fileURLToPath(new URL("../assets/verve.svg", import.meta.url));

function hostOf(url: string): string {
  return new URL(url).host.toLowerCase();
}

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

/** Uploaded content gets no powerful browser features (camera, clipboard, payments, ...). */
const RAW_PERMISSIONS_POLICY = [
  "accelerometer", "autoplay", "camera", "clipboard-read", "clipboard-write", "display-capture",
  "geolocation", "gyroscope", "hid", "magnetometer", "microphone", "midi", "payment", "publickey-credentials-get",
  "screen-wake-lock", "serial", "usb", "xr-spatial-tracking",
].map((feature) => `${feature}=()`).join(", ");

export function createApp(config: Config, store: ShareStore, users: UserStore) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  const isolated = hostOf(config.contentUrl) !== hostOf(config.publicUrl);
  const contentHost = hostOf(config.contentUrl);
  const tokenDigests = config.apiTokens.map(digest);
  const contentOrigin = new URL(config.contentUrl).origin;
  const sharePath = (meta: ShareMeta) => `${shareBase(meta)}/share/${meta.id}`;
  const rawUrl = (meta: ShareMeta) => `${config.contentUrl}${sharePath(meta)}/raw`;
  // Pages embed raw content same-origin (relative) unless a separate content domain is configured.
  const embedUrl = (meta: ShareMeta) => (isolated ? rawUrl(meta) : `${sharePath(meta)}/raw`);

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    next();
  });

  // With a separate content domain, that domain only serves raw share content.
  if (isolated) {
    app.use((req, res, next) => {
      const host = (req.headers.host ?? "").toLowerCase();
      if (host === contentHost && !/^(\/[a-z0-9][a-z0-9_-]{1,31})?\/share\/[A-Za-z0-9]{24}\/raw$/.test(req.path) && req.path !== "/healthz") {
        res.status(404).type("text/plain").send("not found");
        return;
      }
      next();
    });
  }

  const authenticate = (req: Request): Principal | null => {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return null;
    const d = digest(token);
    if (tokenDigests.some((t) => timingSafeEqual(t, d))) return { admin: true };
    const user = users.findByToken(token);
    return user ? { admin: false, user: user.name } : null;
  };

  const requireToken = (req: Request, res: Response, next: NextFunction) => {
    const principal = authenticate(req);
    if (!principal) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    res.locals.principal = principal;
    next();
  };

  const requireAdmin = (_req: Request, res: Response, next: NextFunction) => {
    if (!(res.locals.principal as Principal).admin) {
      res.status(403).json({ error: "admin only" });
      return;
    }
    next();
  };

  const principalOf = (res: Response) => res.locals.principal as Principal;
  /** False once the caller's user has been deleted (e.g. while their request was in flight). */
  const isActive = (p: Principal) => p.user === undefined || users.get(p.user) !== null;
  /** A share the caller may manage, or null (also for other users' shares, so ids don't leak). */
  const ownShare = async (res: Response, id: string) => {
    const meta = isShareId(id) ? await store.get(id) : null;
    return meta && canAccess(principalOf(res), meta) ? meta : null;
  };

  const upload = multer({ storage: multer.memoryStorage(), defParamCharset: "utf8", limits: { fileSize: config.maxUploadBytes, files: 1, fields: 10, fieldSize: 64 * 1024, parts: 12 } });
  const jsonBody = express.json({ limit: Math.ceil(config.maxUploadBytes * 1.4) + 1024 });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/", (_req, res) => {
    res.setHeader("Content-Security-Policy", `${VIEW_CSP_BASE}; img-src 'self'`);
    res.type("html").send(homePage());
  });

  app.get("/admin", (_req, res) => {
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    res.type("html").send(adminPage());
  });

  app.get("/assets/admin.js", (_req, res) => {
    res.type("application/javascript").setHeader("Cache-Control", "no-cache");
    res.send(ADMIN_JS);
  });

  app.get(FAVICON_URL, (_req, res) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    res.sendFile(FAVICON_FILE);
  });

  // ---- API ----
  const api = express.Router();
  api.use(requireToken);

  api.post("/shares", upload.single("file"), jsonBody, async (req, res, next) => {
    try {
      const input = parseUpload(req, { requireFilename: true });
      if (input.data.length > config.maxUploadBytes) throw new TooLarge("content too large");
      const principal = principalOf(res);
      const meta = await store.create({ ...input, owner: principal.user });
      if (!isActive(principal)) {
        await store.delete(meta.id);
        res.status(401).json({ error: "unauthorized" });
        return;
      }
      res.status(201).json(shareView(meta, config));
    } catch (err) {
      next(err);
    }
  });

  api.get("/shares", async (req, res, next) => {
    try {
      const limit = Math.min(Number(req.query.limit ?? 100) || 100, 1000);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const all = (await store.list()).filter((m) => canAccess(principalOf(res), m));
      res.json({ total: all.length, shares: all.slice(offset, offset + limit).map((m) => shareView(m, config)) });
    } catch (err) {
      next(err);
    }
  });

  api.get("/me", (_req, res) => {
    const p = principalOf(res);
    res.json({ admin: p.admin, user: p.user ?? null });
  });

  api.get("/shares/:id", async (req, res) => {
    const meta = await ownShare(res, req.params.id);
    if (!meta) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json(shareView(meta, config));
  });

  api.put("/shares/:id", upload.single("file"), jsonBody, async (req, res, next) => {
    try {
      const current = await ownShare(res, req.params.id);
      if (!current) {
        res.status(404).json({ error: "not found" });
        return;
      }
      const input = parseUpload(req, { requireFilename: false, fallbackFilename: current.filename });
      if (input.data.length > config.maxUploadBytes) throw new TooLarge("content too large");
      const meta = await store.update(current.id, input);
      res.json(shareView(meta!, config));
    } catch (err) {
      next(err);
    }
  });

  api.patch("/shares/:id", jsonBody, async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.title !== undefined && typeof body.title !== "string") throw new BadRequest("title must be a string");
      const patch = { title: body.title as string | undefined, expiresAt: parseExpiry(body.expires_in, body.expires_at) };
      if (patch.title === undefined && patch.expiresAt === undefined) {
        throw new BadRequest("provide title, expires_in or expires_at");
      }
      const meta = (await ownShare(res, req.params.id)) ? await store.patch(req.params.id, patch) : null;
      if (!meta) {
        res.status(404).json({ error: "not found" });
        return;
      }
      res.json(shareView(meta, config));
    } catch (err) {
      next(err);
    }
  });

  api.delete("/shares/:id", async (req, res) => {
    const deleted = !!(await ownShare(res, req.params.id)) && (await store.delete(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: "not found" });
      return;
    }
    res.json({ deleted: true, id: req.params.id });
  });

  // ---- Users (admin only) ----
  const userView = (u: { name: string; createdAt: string }, shares: ShareMeta[]) => ({
    name: u.name,
    created_at: u.createdAt,
    shares: shares.filter((m) => m.owner === u.name).length,
    base_url: `${config.publicUrl}/${u.name}/share/`,
  });

  api.get("/users", requireAdmin, async (_req, res, next) => {
    try {
      const shares = await store.list();
      res.json({ users: users.list().map((u) => userView(u, shares)) });
    } catch (err) {
      next(err);
    }
  });

  api.post("/users", requireAdmin, jsonBody, async (req, res, next) => {
    try {
      const name = (req.body ?? {}).name;
      const invalid = validateUsername(name);
      if (invalid) throw new BadRequest(invalid);
      const created = await users.create(name);
      if (!created) {
        res.status(409).json({ error: `user ${name} already exists` });
        return;
      }
      res.status(201).json({ ...userView(created.user, []), token: created.token });
    } catch (err) {
      next(err);
    }
  });

  api.post("/users/:name/token", requireAdmin, async (req, res, next) => {
    try {
      const token = await users.resetToken(req.params.name);
      if (!token) {
        res.status(404).json({ error: "not found" });
        return;
      }
      res.json({ name: req.params.name, token });
    } catch (err) {
      next(err);
    }
  });

  api.delete("/users/:name", requireAdmin, async (req, res, next) => {
    try {
      const name = req.params.name;
      if (!(await users.delete(name))) {
        res.status(404).json({ error: "not found" });
        return;
      }
      const owned = (await store.list()).filter((m) => m.owner === name);
      for (const m of owned) await store.delete(m.id);
      res.json({ deleted: true, name, shares_deleted: owned.length });
    } catch (err) {
      next(err);
    }
  });

  app.use("/api", api);

  // ---- Remote MCP (Streamable HTTP, stateless) ----
  app.post("/mcp", requireToken, jsonBody, async (req, res) => {
    const principal = principalOf(res);
    const server = createMcpServer(store, config, principal, () => isActive(principal));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("mcp error", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null });
      }
    }
  });
  app.all("/mcp", (_req, res) => {
    res.status(405).setHeader("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "method not allowed" }, id: null });
  });

  // ---- Public share pages ----
  /** A user's share is only reachable under its owner's directory; the admin's only at /share/<id>. */
  const loadShare = async (id: string, owner: string | undefined): Promise<ShareMeta | null> => {
    const meta = await store.get(id);
    if (!meta || meta.owner !== owner) return null;
    if (isExpired(meta)) {
      await store.delete(id);
      return null;
    }
    return meta;
  };

  const sendNotFound = (res: Response) => {
    res.status(404).setHeader("Content-Security-Policy", `${VIEW_CSP_BASE}; img-src 'self'`);
    res.type("html").send(notFoundPage());
  };

  app.get(["/share/:id", "/:user/share/:id"], async (req, res, next) => {
    try {
      const meta = await loadShare(String(req.params.id), req.params.user as string | undefined);
      if (!meta) return sendNotFound(res);
      const content = ["markdown", "text"].includes(meta.kind) ? await store.readContent(meta.id) : Buffer.alloc(0);
      const frameSrc = isolated ? contentOrigin : "'self'";
      const imgSrc = isolated ? `'self' ${contentOrigin}` : "'self'";
      res.setHeader(
        "Content-Security-Policy",
        `${VIEW_CSP_BASE}; img-src ${imgSrc} https: data:; frame-src ${frameSrc}`,
      );
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.setHeader("Cache-Control", "private, no-cache");
      res.type("html").send(renderShare(meta, content, embedUrl(meta), config.htmlAllowScripts));
    } catch (err) {
      next(err);
    }
  });

  app.get(["/share/:id/raw", "/:user/share/:id/raw"], async (req, res, next) => {
    try {
      const meta = await loadShare(String(req.params.id), req.params.user as string | undefined);
      if (!meta) {
        res.status(404).type("text/plain").send("not found");
        return;
      }
      res.setHeader("Vary", "Sec-Fetch-Dest");
      // Uploaded HTML only ever runs inside the share page's sandboxed iframe: a top-level
      // document can always navigate itself, so browsers opening /raw directly get the share page.
      if (meta.kind === "html" && req.headers["sec-fetch-dest"] === "document") {
        res.redirect(302, `${isolated ? config.publicUrl : ""}${sharePath(meta)}`);
        return;
      }
      const host = (req.headers.host ?? "").toLowerCase();
      if (isolated && host !== contentHost && (meta.kind === "html" || meta.kind === "svg")) {
        res.redirect(302, rawUrl(meta));
        return;
      }
      const content = await store.readContent(meta.id);
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.setHeader("Cache-Control", "private, no-cache");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("Permissions-Policy", RAW_PERMISSIONS_POLICY);
      const encodedName = encodeURIComponent(meta.filename);
      if (meta.kind === "html") {
        // Opaque origin: scripts in uploaded HTML can never read Verve's cookies, storage or API.
        res.setHeader("Content-Security-Policy", `sandbox ${htmlSandbox(config.htmlAllowScripts)}`);
      } else if (meta.kind === "svg") {
        res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
      } else if (meta.kind !== "pdf") {
        res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
      }
      const disposition = meta.kind === "file" ? "attachment" : "inline";
      res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodedName}`);
      res.setHeader("ETag", `W/"${meta.size}-${Date.parse(meta.updatedAt)}"`);
      res.type(meta.mime).send(content);
    } catch (err) {
      next(err);
    }
  });

  app.use((_req, res) => {
    sendNotFound(res);
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof BadRequest) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof TooLarge) {
      res.status(413).json({ error: err.message });
      return;
    }
    if (err instanceof multer.MulterError) {
      res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: err.message });
      return;
    }
    const e = err as { type?: string; status?: number };
    if (e?.type === "entity.too.large") {
      res.status(413).json({ error: "payload too large" });
      return;
    }
    if (e?.type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid JSON" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "internal error" });
  });

  return app;
}

