import path from "node:path";

export type ShareKind = "markdown" | "html" | "text" | "image" | "svg" | "pdf" | "file";

interface TypeInfo {
  kind: ShareKind;
  mime: string;
}

const TEXT_EXTS = [
  "txt", "log", "json", "csv", "tsv", "yaml", "yml", "toml", "xml", "ini", "conf",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "go", "rs", "java", "kt", "c", "h",
  "cpp", "hpp", "cs", "rb", "php", "sh", "bash", "zsh", "sql", "css", "scss", "swift",
  "lua", "r", "dart", "vue", "svelte", "diff", "patch",
];

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
};

export function extensionOf(filename: string): string {
  return path.extname(filename).slice(1).toLowerCase();
}

/** The type is derived from the file extension only; the client-sent MIME type is never trusted. */
export function detectType(filename: string): TypeInfo {
  const ext = extensionOf(filename);
  if (ext === "md" || ext === "markdown") return { kind: "markdown", mime: "text/plain; charset=utf-8" };
  if (ext === "html" || ext === "htm") return { kind: "html", mime: "text/html; charset=utf-8" };
  if (ext === "svg") return { kind: "svg", mime: "image/svg+xml" };
  if (ext === "pdf") return { kind: "pdf", mime: "application/pdf" };
  if (IMAGE_MIME[ext]) return { kind: "image", mime: IMAGE_MIME[ext] };
  if (TEXT_EXTS.includes(ext) || ext === "") return { kind: "text", mime: "text/plain; charset=utf-8" };
  return { kind: "file", mime: "application/octet-stream" };
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "_").trim();
  const safe = base.replace(/^\.+/, "").slice(0, 200);
  return safe || "untitled.txt";
}
