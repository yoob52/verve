import { createRequire } from "node:module";
import fs from "node:fs";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js";
import type { ShareMeta } from "./store.js";
import { extensionOf } from "./types.js";

const require = createRequire(import.meta.url);
const hljsLight = fs.readFileSync(require.resolve("highlight.js/styles/github.css"), "utf8");
const hljsDark = fs.readFileSync(require.resolve("highlight.js/styles/github-dark.css"), "utf8");

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function highlight(code: string, lang: string): string {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      /* fall through */
    }
  }
  return escapeHtml(code);
}

// Raw HTML inside markdown is disabled: it is escaped, never rendered.
const md: MarkdownIt = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: false,
  highlight: (code, lang) => `<pre class="hljs"><code>${highlight(code, lang)}</code></pre>`,
});

const defaultLinkOpen = md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = tokens[idx].attrGet("href") ?? "";
  if (/^https?:\/\//i.test(href)) {
    tokens[idx].attrSet("target", "_blank");
    tokens[idx].attrSet("rel", "noopener noreferrer nofollow");
  }
  return defaultLinkOpen(tokens, idx, options, env, self);
};

export function renderMarkdown(source: string): string {
  return md.render(source);
}

const BASE_CSS = `
:root{--bg:#fff;--surface:#f6f8fa;--text:#1f2328;--text-muted:#656d76;--border:#d0d7de;--accent:#0969da;--accent-fg:#fff;--danger:#cf222e;--radius:6px;--font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--surface:#161b22;--text:#e6edf3;--text-muted:#8d96a0;--border:#30363d;--accent:#4493f8;--accent-fg:#0d1117;--danger:#f85149}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font-family:var(--font);line-height:1.6}
a{color:var(--accent)}
.wrap{max-width:860px;margin:0 auto;padding:32px 20px 64px}
.meta{color:var(--text-muted);font-size:13px;margin-bottom:24px;display:flex;gap:12px;flex-wrap:wrap;align-items:center}
.meta a{color:var(--text-muted)}
code,pre{font-family:var(--mono);font-size:13.5px}
pre{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;overflow:auto;line-height:1.5}
pre.hljs{padding:14px 16px}
:not(pre)>code{background:var(--surface);border:1px solid var(--border);border-radius:4px;padding:.1em .35em}
.md h1,.md h2{border-bottom:1px solid var(--border);padding-bottom:.3em}
.md img{max-width:100%}
.md table{border-collapse:collapse;display:block;overflow:auto;max-width:100%}
.md th,.md td{border:1px solid var(--border);padding:6px 12px}
.md tr:nth-child(2n){background:var(--surface)}
.md blockquote{margin:0;padding:0 1em;color:var(--text-muted);border-left:4px solid var(--border)}
.md hr{border:0;border-top:1px solid var(--border)}
.full{position:fixed;inset:0;width:100%;height:100%;border:0;display:block;background:#fff}
.center{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.center img{max-width:100%;max-height:calc(100vh - 40px)}
.card{border:1px solid var(--border);border-radius:var(--radius);background:var(--surface);padding:24px;max-width:480px;width:100%}
.btn{display:inline-block;background:var(--accent);color:var(--accent-fg);border:0;border-radius:var(--radius);padding:8px 16px;text-decoration:none;font:inherit;font-size:14px;cursor:pointer}
.muted{color:var(--text-muted)}
`;

export const VIEW_CSS = `${BASE_CSS}
${hljsLight}
@media (prefers-color-scheme:dark){${hljsDark}}
.hljs{background:transparent}`;

export const FAVICON_URL = "/assets/verve.svg";

export function page(opts: { title: string; body: string; css?: string; head?: string; noindex?: boolean }): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${opts.noindex === false ? "" : '<meta name="robots" content="noindex,nofollow">'}
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(opts.title)}</title>
<link rel="icon" type="image/svg+xml" href="${FAVICON_URL}">
<style>${opts.css ?? BASE_CSS}</style>
${opts.head ?? ""}
</head>
<body>
${opts.body}
</body>
</html>`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function metaLine(meta: ShareMeta, rawUrl: string): string {
  const date = meta.updatedAt.slice(0, 10);
  return `<div class="meta"><span>${escapeHtml(meta.filename)}</span><span>${date}</span><a href="${escapeHtml(rawUrl)}" rel="noreferrer">原文</a></div>`;
}

export function renderShare(meta: ShareMeta, content: Buffer, rawUrl: string, htmlAllowScripts = true): string {
  const title = meta.title;
  const raw = escapeHtml(rawUrl);
  switch (meta.kind) {
    case "markdown":
      return page({
        title,
        css: VIEW_CSS,
        body: `<main class="wrap">${metaLine(meta, rawUrl)}<article class="md">${renderMarkdown(content.toString("utf8"))}</article></main>`,
      });
    case "html":
      return page({
        title,
        body: `<iframe class="full" src="${raw}" title="${escapeHtml(title)}" sandbox="${htmlSandbox(htmlAllowScripts)}" referrerpolicy="no-referrer" allow="fullscreen"></iframe>`,
      });
    case "pdf":
      return page({
        title,
        body: `<iframe class="full" src="${raw}" title="${escapeHtml(title)}" referrerpolicy="no-referrer"></iframe>`,
      });
    case "image":
    case "svg":
      return page({
        title,
        body: `<div class="center"><img src="${raw}" alt="${escapeHtml(title)}"></div>`,
      });
    case "text": {
      const lang = extensionOf(meta.filename);
      return page({
        title,
        css: VIEW_CSS,
        body: `<main class="wrap">${metaLine(meta, rawUrl)}<pre class="hljs"><code>${highlight(content.toString("utf8"), lang)}</code></pre></main>`,
      });
    }
    default:
      return page({
        title,
        body: `<div class="center"><div class="card"><h2 style="margin-top:0;word-break:break-all">${escapeHtml(title)}</h2><p class="muted">${escapeHtml(meta.filename)} · ${formatSize(meta.size)}</p><a class="btn" href="${raw}" rel="noreferrer">下载</a></div></div>`,
      });
  }
}

/**
 * Sandbox tokens for user HTML. Never includes allow-same-origin, allow-top-navigation,
 * allow-forms or allow-popups-to-escape-sandbox: popups inherit the same sandbox.
 */
export function htmlSandbox(allowScripts: boolean): string {
  const tokens = ["allow-popups", "allow-modals", "allow-downloads"];
  if (allowScripts) tokens.unshift("allow-scripts");
  return tokens.join(" ");
}

export function notFoundPage(message = "内容不存在或已被删除"): string {
  return page({ title: "Not found", body: `<div class="center"><div class="card"><h2 style="margin-top:0">404</h2><p class="muted">${escapeHtml(message)}</p></div></div>` });
}
