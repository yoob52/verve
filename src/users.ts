import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

export interface User {
  name: string;
  createdAt: string;
}

interface StoredUser extends User {
  tokenHash: string;
}

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;

/** First path segments Verve itself uses (or may use), so they can't become user directories. */
const RESERVED = new Set([
  "admin", "api", "mcp", "share", "shares", "assets", "static", "healthz", "health", "favicon.ico", "robots.txt",
  "raw", "user", "users", "login", "logout", "www", "root", "verve", "public",
]);

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function validateUsername(name: unknown): string | null {
  if (typeof name !== "string" || !USERNAME_PATTERN.test(name)) {
    return "username must be 2-32 chars: lowercase letters, digits, - or _, starting with a letter or digit";
  }
  if (RESERVED.has(name)) return `username "${name}" is reserved`;
  return null;
}

/** Users live in data/users.json; only token hashes are stored. */
export class UserStore {
  private readonly file: string;
  private users: StoredUser[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.resolve(dataDir, "users.json");
  }

  async init(): Promise<void> {
    try {
      this.users = JSON.parse(await fs.readFile(this.file, "utf8")) as StoredUser[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      this.users = [];
    }
  }

  list(): User[] {
    return this.users.map(({ name, createdAt }) => ({ name, createdAt }));
  }

  get(name: string): User | null {
    const u = this.users.find((x) => x.name === name);
    return u ? { name: u.name, createdAt: u.createdAt } : null;
  }

  findByToken(token: string): User | null {
    if (!token) return null;
    const h = hashToken(token);
    const u = this.users.find((x) => x.tokenHash === h);
    return u ? { name: u.name, createdAt: u.createdAt } : null;
  }

  /** Returns the new user's token; it is not stored and can't be shown again. */
  create(name: string): Promise<{ user: User; token: string } | null> {
    return this.mutate(() => {
      if (this.users.some((x) => x.name === name)) return null;
      const token = newToken();
      const user = { name, createdAt: new Date().toISOString() };
      this.users.push({ ...user, tokenHash: hashToken(token) });
      return { user, token };
    });
  }

  resetToken(name: string): Promise<string | null> {
    return this.mutate(() => {
      const u = this.users.find((x) => x.name === name);
      if (!u) return null;
      const token = newToken();
      u.tokenHash = hashToken(token);
      return token;
    });
  }

  delete(name: string): Promise<boolean> {
    return this.mutate(() => {
      const before = this.users.length;
      this.users = this.users.filter((x) => x.name !== name);
      return this.users.length !== before;
    });
  }

  /** Serializes changes and persists them atomically; on a failed write the change is rolled back. */
  private mutate<T>(fn: () => T): Promise<T> {
    const run = this.queue.then(async () => {
      const snapshot = this.users.map((u) => ({ ...u }));
      const out = fn();
      try {
        const tmp = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(this.users, null, 2), { mode: 0o600 });
        await fs.rename(tmp, this.file);
      } catch (err) {
        this.users = snapshot;
        throw err;
      }
      return out;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function newToken(): string {
  return `vu_${randomBytes(24).toString("base64url")}`;
}
