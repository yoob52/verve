import type { Request } from "express";
import type { ShareInput } from "./store.js";

export class BadRequest extends Error {}
export class TooLarge extends Error {}

const MAX_LIFETIME_SECONDS = 100 * 365 * 24 * 3600;

const isNever = (value: unknown) => value === null || value === "never" || value === 0 || value === "0";

/**
 * Resolves `expires_in` (seconds from now) or `expires_at` (ISO 8601 time) to an absolute expiry.
 * Returns undefined when neither is given, null for "never expires" (null, 0, "never").
 */
export function parseExpiry(expiresIn: unknown, expiresAt: unknown, now = Date.now()): string | null | undefined {
  const hasIn = expiresIn !== undefined && expiresIn !== "";
  const hasAt = expiresAt !== undefined && expiresAt !== "";
  if (hasIn && hasAt) throw new BadRequest("give either expires_in or expires_at, not both");
  if (hasIn) {
    if (isNever(expiresIn)) return null;
    const valid = typeof expiresIn === "number" || (typeof expiresIn === "string" && expiresIn.trim() !== "");
    const n = valid ? Number(expiresIn) : NaN;
    if (!Number.isFinite(n) || n < 0) throw new BadRequest("expires_in must be a non-negative number of seconds");
    if (n > MAX_LIFETIME_SECONDS) throw new BadRequest("expires_in must be at most 100 years");
    if (n === 0) return null;
    return new Date(now + Math.ceil(n) * 1000).toISOString();
  }
  if (hasAt) {
    if (isNever(expiresAt)) return null;
    const t = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
    if (Number.isNaN(t)) throw new BadRequest("expires_at must be an ISO 8601 time, e.g. 2027-01-31T18:00:00+08:00");
    if (t <= now) throw new BadRequest("expires_at must be in the future");
    if (t > now + MAX_LIFETIME_SECONDS * 1000) throw new BadRequest("expires_at must be within 100 years");
    return new Date(t).toISOString();
  }
  return undefined;
}

/** Accepts multipart (`file` field) or JSON `{ content, filename, encoding?, title?, expires_in? | expires_at? }`. */
export function parseUpload(req: Request, opts: { requireFilename: boolean; fallbackFilename?: string }): ShareInput {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const title = typeof body.title === "string" ? body.title : undefined;
  const expiresAt = parseExpiry(body.expires_in, body.expires_at);

  if (req.file) {
    const filename = typeof body.filename === "string" && body.filename ? body.filename : req.file.originalname;
    return { data: req.file.buffer, filename, title, expiresAt };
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
  return { data, filename, title, expiresAt };
}
