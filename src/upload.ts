import type { Request } from "express";
import type { ShareInput } from "./store.js";

export class BadRequest extends Error {}
export class TooLarge extends Error {}

function parseExpires(value: unknown): number | null | undefined {
  if (value === undefined || value === "") return undefined;
  if (value === null || value === "0" || value === 0 || value === "never") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new BadRequest("expires_in must be a non-negative number of seconds");
  return n > 0 ? Math.ceil(n) : null;
}

/** Accepts multipart (`file` field) or JSON `{ content, filename, encoding?, title?, expires_in? }`. */
export function parseUpload(req: Request, opts: { requireFilename: boolean; fallbackFilename?: string }): ShareInput {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const title = typeof body.title === "string" ? body.title : undefined;
  const expiresInSeconds = parseExpires(body.expires_in);

  if (req.file) {
    const filename = typeof body.filename === "string" && body.filename ? body.filename : req.file.originalname;
    return { data: req.file.buffer, filename, title, expiresInSeconds };
  }

  if (typeof body.content !== "string") throw new BadRequest("provide a multipart `file` or a JSON `content` string");
  const encoding = body.encoding ?? "utf8";
  if (encoding !== "utf8" && encoding !== "base64") throw new BadRequest("encoding must be utf8 or base64");
  let filename = typeof body.filename === "string" ? body.filename : "";
  if (!filename) {
    if (opts.requireFilename) throw new BadRequest("filename is required (its extension decides how the content is shown, e.g. report.md)");
    filename = opts.fallbackFilename ?? "untitled.txt";
  }
  const data = Buffer.from(body.content, encoding);
  return { data, filename, title, expiresInSeconds };
}
