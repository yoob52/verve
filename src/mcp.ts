import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "./config.js";
import type { ShareMeta, ShareStore } from "./store.js";
import { isShareId } from "./ids.js";

export function shareView(meta: ShareMeta, config: Config) {
  return {
    id: meta.id,
    url: `${config.publicUrl}/share/${meta.id}`,
    title: meta.title,
    filename: meta.filename,
    kind: meta.kind,
    size: meta.size,
    created_at: meta.createdAt,
    updated_at: meta.updatedAt,
    expires_at: meta.expiresAt,
  };
}

function result(value: unknown, text: string) {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: value as Record<string, unknown>,
  };
}

function error(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

export const contentArgs = {
  content: z.string().describe("The full file content (UTF-8 text, or base64 when encoding is base64)"),
  filename: z.string().describe("File name; the extension decides rendering: .md markdown, .html sandboxed page, .png/.jpg image, .pdf, .txt/.json/code as text"),
  title: z.string().optional().describe("Optional title; defaults to the first heading or <title>"),
  encoding: z.enum(["utf8", "base64"]).optional().describe("Content encoding, default utf8"),
  expires_in_seconds: z.number().int().positive().optional().describe("Optional lifetime in seconds; never expires when omitted"),
};

/** Remote MCP server exposed at /mcp. Each request gets a fresh, stateless instance. */
export function createMcpServer(store: ShareStore, config: Config): McpServer {
  const server = new McpServer({ name: "verve", version: "0.1.0" });

  server.registerTool(
    "upload_content",
    {
      title: "Upload content to Verve",
      description: "Publish a document (markdown, HTML, text, image, PDF...) and get a private, unguessable share link.",
      inputSchema: contentArgs,
    },
    async ({ content, filename, title, encoding, expires_in_seconds }) => {
      const data = Buffer.from(content, encoding ?? "utf8");
      if (data.length > config.maxUploadBytes) return error(`content exceeds ${config.maxUploadBytes} bytes`);
      const meta = await store.create({ data, filename, title, expiresInSeconds: expires_in_seconds ?? null });
      const view = shareView(meta, config);
      return result(view, `Shared: ${view.url}`);
    },
  );

  server.registerTool(
    "update_share",
    {
      title: "Replace a share's content",
      description: "Replace the content of an existing share; the link stays the same.",
      inputSchema: {
        id: z.string().describe("Share id"),
        content: contentArgs.content,
        filename: contentArgs.filename.optional(),
        title: contentArgs.title,
        encoding: contentArgs.encoding,
      },
    },
    async ({ id, content, filename, title, encoding }) => {
      const current = isShareId(id) ? await store.get(id) : null;
      if (!current) return error(`share ${id} not found`);
      const data = Buffer.from(content, encoding ?? "utf8");
      if (data.length > config.maxUploadBytes) return error(`content exceeds ${config.maxUploadBytes} bytes`);
      const meta = await store.update(id, { data, filename: filename ?? current.filename, title });
      const view = shareView(meta!, config);
      return result(view, `Updated: ${view.url}`);
    },
  );

  server.registerTool(
    "list_shares",
    {
      title: "List shares",
      description: "List shared documents, newest first.",
      inputSchema: { limit: z.number().int().positive().max(500).optional().describe("Max items, default 50") },
    },
    async ({ limit }) => {
      const shares = (await store.list()).slice(0, limit ?? 50).map((m) => shareView(m, config));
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
      const deleted = isShareId(id) && (await store.delete(id));
      return deleted ? result({ deleted: true, id }, `Deleted ${id}`) : error(`share ${id} not found`);
    },
  );

  return server;
}
