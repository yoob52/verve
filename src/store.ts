import fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { isShareId, newShareId } from "./ids.js";
import { detectType, sanitizeFilename, type ShareKind } from "./types.js";

export interface ShareMeta {
  id: string;
  title: string;
  filename: string;
  kind: ShareKind;
  mime: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  /** Username that owns the share; absent for the admin's shares. */
  owner?: string;
}

export interface ShareInput {
  data: Buffer;
  filename: string;
  title?: string;
  /** Absolute expiry; null never expires. Omitted: never on create, unchanged on update. */
  expiresAt?: string | null;
  /** Owner on create; ignored on update. */
  owner?: string;
}

export interface ShareMetaPatch {
  title?: string;
  expiresAt?: string | null;
}

const META_FILE = "meta.json";
const CONTENT_FILE = "content";

export class ShareStore {
  private readonly root: string;

  constructor(dataDir: string) {
    this.root = path.resolve(dataDir, "shares");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
  }

  private dir(id: string): string {
    if (!isShareId(id)) throw new Error("invalid share id");
    return path.join(this.root, id);
  }

  async create(input: ShareInput): Promise<ShareMeta> {
    let id = newShareId();
    while (await this.exists(id)) id = newShareId();
    const now = new Date().toISOString();
    const meta = this.buildMeta(id, input, now, now);
    await fs.mkdir(this.dir(id));
    await this.write(meta, input.data);
    return meta;
  }

  async update(id: string, input: ShareInput): Promise<ShareMeta | null> {
    const current = await this.get(id);
    if (!current) return null;
    const meta = this.buildMeta(id, {
      ...input,
      owner: current.owner,
      title: input.title ?? current.title,
      expiresAt: input.expiresAt === undefined ? current.expiresAt : input.expiresAt,
    }, current.createdAt, new Date().toISOString());
    await this.write(meta, input.data);
    return meta;
  }

  /** Changes title and/or expiry without touching the content. */
  async patch(id: string, patch: ShareMetaPatch): Promise<ShareMeta | null> {
    const current = await this.get(id);
    if (!current) return null;
    const meta: ShareMeta = { ...current, updatedAt: new Date().toISOString() };
    if (patch.title !== undefined) meta.title = patch.title.trim().slice(0, 200) || current.title;
    if (patch.expiresAt !== undefined) meta.expiresAt = patch.expiresAt;
    await this.writeMeta(meta);
    return meta;
  }

  private buildMeta(id: string, input: ShareInput, createdAt: string, updatedAt: string): ShareMeta {
    const filename = sanitizeFilename(input.filename);
    const { kind, mime } = detectType(filename);
    const title = (input.title?.trim() || deriveTitle(filename, kind, input.data)).slice(0, 200);
    const meta: ShareMeta = { id, title, filename, kind, mime, size: input.data.length, createdAt, updatedAt, expiresAt: input.expiresAt ?? null };
    if (input.owner) meta.owner = input.owner;
    return meta;
  }

  private async write(meta: ShareMeta, data: Buffer): Promise<void> {
    const dir = this.dir(meta.id);
    const suffix = `.${randomBytes(6).toString("hex")}.tmp`;
    await fs.writeFile(path.join(dir, CONTENT_FILE + suffix), data);
    await fs.rename(path.join(dir, CONTENT_FILE + suffix), path.join(dir, CONTENT_FILE));
    await this.writeMeta(meta);
  }

  private async writeMeta(meta: ShareMeta): Promise<void> {
    const dir = this.dir(meta.id);
    const tmp = path.join(dir, `${META_FILE}.${randomBytes(6).toString("hex")}.tmp`);
    await fs.writeFile(tmp, JSON.stringify(meta, null, 2));
    await fs.rename(tmp, path.join(dir, META_FILE));
  }

  async exists(id: string): Promise<boolean> {
    try {
      await fs.access(this.dir(id));
      return true;
    } catch {
      return false;
    }
  }

  async get(id: string): Promise<ShareMeta | null> {
    if (!isShareId(id)) return null;
    try {
      const raw = await fs.readFile(path.join(this.dir(id), META_FILE), "utf8");
      return JSON.parse(raw) as ShareMeta;
    } catch {
      return null;
    }
  }

  async readContent(id: string): Promise<Buffer> {
    return fs.readFile(path.join(this.dir(id), CONTENT_FILE));
  }

  async list(): Promise<ShareMeta[]> {
    const entries = await fs.readdir(this.root, { withFileTypes: true });
    const metas = await Promise.all(
      entries.filter((e) => e.isDirectory() && isShareId(e.name)).map((e) => this.get(e.name)),
    );
    return metas
      .filter((m): m is ShareMeta => m !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async delete(id: string): Promise<boolean> {
    if (!(await this.exists(id))) return false;
    await fs.rm(this.dir(id), { recursive: true, force: true });
    return true;
  }

  async purgeExpired(now = Date.now()): Promise<number> {
    let removed = 0;
    for (const meta of await this.list()) {
      if (!isExpired(meta, now)) continue;
      const fresh = await this.get(meta.id);
      if (fresh && isExpired(fresh, now)) {
        await this.delete(meta.id);
        removed++;
      }
    }
    return removed;
  }
}

export function isExpired(meta: ShareMeta, now = Date.now()): boolean {
  return meta.expiresAt !== null && Date.parse(meta.expiresAt) <= now;
}

function deriveTitle(filename: string, kind: ShareKind, data: Buffer): string {
  const head = data.subarray(0, 64 * 1024).toString("utf8");
  if (kind === "markdown") {
    const m = head.match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/m);
    if (m) return m[1];
  }
  if (kind === "html") {
    const m = head.match(/<title[^>]*>([^<]*)<\/title>/i);
    if (m && m[1].trim()) return decodeEntities(m[1].trim());
  }
  return filename;
}

function decodeEntities(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}
