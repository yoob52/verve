#!/usr/bin/env node
/**
 * Local stdio MCP server for Verve. Lets a local agent publish files from disk.
 * Env: VERVE_URL (e.g. https://share.example.com), VERVE_TOKEN (the API token).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { contentArgs, expiryArgs, expiryNote } from "./mcp.js";

const baseUrl = (process.env.VERVE_URL ?? "").replace(/\/+$/, "");
const token = process.env.VERVE_TOKEN ?? "";

if (!baseUrl || !token) {
  console.error("verve-mcp: set VERVE_URL and VERVE_TOKEN");
  process.exit(1);
}

type Share = { id: string; url: string; title: string; filename: string; kind: string; size: number; expires_at: string | null };

async function call<T>(method: string, pathname: string, body?: unknown): Promise<T> {
  const res = await fetch(`${baseUrl}/api${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(`Verve ${res.status}: ${data.error ?? res.statusText}`);
  return data as T;
}

async function readLocal(filePath: string) {
  const resolved = path.resolve(filePath.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
  const data = await fs.readFile(resolved);
  return { content: data.toString("base64"), encoding: "base64" as const, filename: path.basename(resolved) };
}

const ok = (share: Share, verb: string) => ({
  content: [{ type: "text" as const, text: `${verb}: ${share.url}${expiryNote(share.expires_at)}` }],
  structuredContent: share as unknown as Record<string, unknown>,
});
const fail = (err: unknown) => ({
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
  isError: true,
});

const server = new McpServer({ name: "verve", version: "0.1.0" });

server.registerTool(
  "upload_file",
  {
    title: "Upload a local file to Verve",
    description: "Publish a file from disk (markdown, HTML, image, PDF, text...) and get a private share link.",
    inputSchema: {
      path: z.string().describe("Absolute or relative path of the local file"),
      title: contentArgs.title,
      filename: z.string().optional().describe("Override the file name shown and used for type detection"),
      expires_in_seconds: contentArgs.expires_in_seconds,
      expires_at: contentArgs.expires_at,
    },
  },
  async ({ path: p, title, filename, expires_in_seconds, expires_at }) => {
    try {
      const file = await readLocal(p);
      const share = await call<Share>("POST", "/shares", {
        ...file,
        filename: filename ?? file.filename,
        title,
        expires_in: expires_in_seconds,
        expires_at,
      });
      return ok(share, "Shared");
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "upload_content",
  {
    title: "Upload content to Verve",
    description: "Publish content passed inline and get a private share link. The filename extension decides rendering.",
    inputSchema: contentArgs,
  },
  async ({ content, filename, title, encoding, expires_in_seconds, expires_at }) => {
    try {
      const share = await call<Share>("POST", "/shares", { content, filename, title, encoding, expires_in: expires_in_seconds, expires_at });
      return ok(share, "Shared");
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "update_share",
  {
    title: "Replace a share's content",
    description: "Replace an existing share's content from a local file or inline content; the link stays the same. Expiry is kept unless given.",
    inputSchema: {
      id: z.string().describe("Share id"),
      path: z.string().optional().describe("Local file to upload"),
      content: z.string().optional().describe("Inline content (used when path is omitted)"),
      encoding: contentArgs.encoding,
      filename: z.string().optional(),
      title: contentArgs.title,
      ...expiryArgs,
    },
  },
  async ({ id, path: p, content, encoding, filename, title, expires_in_seconds, expires_at }) => {
    try {
      let body: Record<string, unknown>;
      if (p) {
        const file = await readLocal(p);
        body = { ...file, filename: filename ?? file.filename, title };
      } else if (content !== undefined) {
        body = { content, encoding, filename, title };
      } else {
        throw new Error("provide path or content");
      }
      body = { ...body, expires_in: expires_in_seconds, expires_at };
      return ok(await call<Share>("PUT", `/shares/${encodeURIComponent(id)}`, body), "Updated");
    } catch (err) {
      return fail(err);
    }
  },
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
  async ({ id, expires_in_seconds, expires_at, never }) => {
    try {
      const given = [expires_in_seconds !== undefined, expires_at !== undefined, never === true].filter(Boolean).length;
      if (given !== 1) throw new Error("give exactly one of expires_in_seconds, expires_at or never: true");
      const body = never ? { expires_at: "never" } : { expires_in: expires_in_seconds, expires_at };
      const share = await call<Share>("PATCH", `/shares/${encodeURIComponent(id)}`, body);
      return ok(share, share.expires_at ? "Expiry set" : "Never expires");
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "list_shares",
  {
    title: "List shares",
    description: "List shared documents, newest first.",
    inputSchema: { limit: z.number().int().positive().max(500).optional() },
  },
  async ({ limit }) => {
    try {
      const { shares } = await call<{ shares: Share[] }>("GET", `/shares?limit=${limit ?? 50}`);
      const text = shares.length ? shares.map((s) => `${s.title} (${s.filename}) ${s.url}`).join("\n") : "No shares yet.";
      return { content: [{ type: "text" as const, text }], structuredContent: { shares } };
    } catch (err) {
      return fail(err);
    }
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
    try {
      await call("DELETE", `/shares/${encodeURIComponent(id)}`);
      return { content: [{ type: "text" as const, text: `Deleted ${id}` }], structuredContent: { deleted: true, id } };
    } catch (err) {
      return fail(err);
    }
  },
);

await server.connect(new StdioServerTransport());
