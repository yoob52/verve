import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { ShareMeta, ShareStore } from "./store.js";
import { canAccess, type Principal } from "./auth.js";
import { isShareId } from "./ids.js";
import { BadRequest, parseExpiry } from "./upload.js";

export function shareView(meta: ShareMeta, config: Config) {
  return {
    id: meta.id,
    url: `${config.publicUrl}${shareBase(meta)}/share/${meta.id}`,
    owner: meta.owner ?? null,
    title: meta.title,
    filename: meta.filename,
    kind: meta.kind,
    size: meta.size,
    created_at: meta.createdAt,
    updated_at: meta.updatedAt,
    expires_at: meta.expiresAt,
  };
}

/** Path prefix of a share's links: "" for the admin's shares, "/<user>" for a user's. */
export const shareBase = (meta: Pick<ShareMeta, "owner">) => (meta.owner ? `/${meta.owner}` : "");

function result(value: unknown, text: string) {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: value as Record<string, unknown>,
  };
}

function error(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/** Runs a tool body, turning invalid-input errors into MCP tool errors. */
async function guarded<T>(fn: () => Promise<T>): Promise<T | ReturnType<typeof error>> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BadRequest) return error(err.message);
    throw err;
  }
}

export const expiryArgs = {
  expires_in_seconds: z.number().int().positive().optional().describe("Lifetime in seconds from now"),
  expires_at: z.string().optional().describe("Absolute expiry as ISO 8601, e.g. 2027-01-31T18:00:00+08:00 (use instead of expires_in_seconds)"),
};

export const contentArgs = {
  content: z.string().describe("The full file content (UTF-8 text, or base64 when encoding is base64)"),
  filename: z.string().describe("File name; the extension decides rendering: .md markdown, .html sandboxed page, .png/.jpg image, .pdf, .txt/.json/code as text"),
  title: z.string().optional().describe("Optional title; defaults to the first heading or <title>"),
  encoding: z.enum(["utf8", "base64"]).optional().describe("Content encoding, default utf8"),
  expires_in_seconds: expiryArgs.expires_in_seconds.describe("Optional lifetime in seconds; never expires when omitted"),
  expires_at: expiryArgs.expires_at,
};

export const expiryNote = (expiresAt: string | null) => (expiresAt ? ` (expires ${expiresAt})` : "");

/** Remote MCP server exposed at /mcp. Each request gets a fresh, stateless instance. */
/** `isActive` re-checks the caller after a write, so an upload racing its user's deletion is undone. */
export function createMcpServer(store: ShareStore, config: Config, principal: Principal, isActive: () => boolean = () => true): McpServer {
  const server = new McpServer({ name: "verve", version: "0.1.0" });
  const getOwn = async (id: string) => {
    const meta = isShareId(id) ? await store.get(id) : null;
    return meta && canAccess(principal, meta) ? meta : null;
  };

  server.registerTool(
    "upload_content",
    {
      title: "Upload content to Verve",
      description: "Publish a document (markdown, HTML, text, image, PDF...) and get a private, unguessable share link.",
      inputSchema: contentArgs,
    },
    async ({ content, filename, title, encoding, expires_in_seconds, expires_at }) => guarded(async () => {
      const expiresAt = parseExpiry(expires_in_seconds, expires_at) ?? null;
      const data = Buffer.from(content, encoding ?? "utf8");
      if (data.length > config.maxUploadBytes) return error(`content exceeds ${config.maxUploadBytes} bytes`);
      const meta = await store.create({ data, filename, title, expiresAt, owner: principal.user });
      if (!isActive()) {
        await store.delete(meta.id);
        return error("unauthorized");
      }
      const view = shareView(meta, config);
      return result(view, `Shared: ${view.url}${expiryNote(view.expires_at)}`);
    }),
  );

  server.registerTool(
    "update_share",
    {
      title: "Replace a share's content",
      description: "Replace the content of an existing share; the link stays the same. Expiry is kept unless given.",
      inputSchema: {
        id: z.string().describe("Share id"),
        content: contentArgs.content,
        filename: contentArgs.filename.optional(),
        title: contentArgs.title,
        encoding: contentArgs.encoding,
        ...expiryArgs,
      },
    },
    async ({ id, content, filename, title, encoding, expires_in_seconds, expires_at }) => guarded(async () => {
      const current = await getOwn(id);
      if (!current) return error(`share ${id} not found`);
      const expiresAt = parseExpiry(expires_in_seconds, expires_at);
      const data = Buffer.from(content, encoding ?? "utf8");
      if (data.length > config.maxUploadBytes) return error(`content exceeds ${config.maxUploadBytes} bytes`);
      const meta = await store.update(id, { data, filename: filename ?? current.filename, title, expiresAt });
      const view = shareView(meta!, config);
      return result(view, `Updated: ${view.url}${expiryNote(view.expires_at)}`);
    }),
  );

  server.registerTool(
    "set_share_expiry",
    {
      title: "Change a share's expiry",
      description: "Extend, shorten or remove a share's expiry without changing its content or link. Give exactly one of expires_in_seconds, expires_at or never.",
      inputSchema: {
        id: z.string().describe("Share id"),
        ...expiryArgs,
        never: z.boolean().optional().describe("true: the link never expires"),
      },
    },
    async ({ id, expires_in_seconds, expires_at, never }) => guarded(async () => {
      const given = [expires_in_seconds !== undefined, expires_at !== undefined, never === true].filter(Boolean).length;
      if (given !== 1) return error("give exactly one of expires_in_seconds, expires_at or never: true");
      const expiresAt = never ? null : parseExpiry(expires_in_seconds, expires_at);
      const meta = (await getOwn(id)) ? await store.patch(id, { expiresAt }) : null;
      if (!meta) return error(`share ${id} not found`);
      const view = shareView(meta, config);
      return result(view, `${view.url}${expiryNote(view.expires_at) || " never expires"}`);
    }),
  );

  server.registerTool(
    "list_shares",
    {
      title: "List shares",
      description: "List shared documents, newest first.",
      inputSchema: { limit: z.number().int().positive().max(500).optional().describe("Max items, default 50") },
    },
    async ({ limit }) => {
      const shares = (await store.list()).filter((m) => canAccess(principal, m)).slice(0, limit ?? 50).map((m) => shareView(m, config));
      const text = shares.length
        ? shares.map((s) => `${s.title} (${s.filename}) ${s.url}`).join("\n")
        : "No shares yet.";
      return result({ shares }, text);
    },
  );

  server.registerTool(
    "delete_share",
    {
      title: "Delete a share",
      description: "Delete a share by id; its link stops working immediately.",
      inputSchema: { id: z.string().describe("Share id (the part after /share/)") },
    },
    async ({ id }) => {
      const deleted = !!(await getOwn(id)) && (await store.delete(id));
      return deleted ? result({ deleted: true, id }, `Deleted ${id}`) : error(`share ${id} not found`);
    },
  );

  return server;
}
