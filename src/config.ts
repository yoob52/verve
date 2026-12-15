export interface Config {
  port: number;
  host: string;
  dataDir: string;
  publicUrl: string;
  contentUrl: string;
  apiTokens: string[];
  maxUploadBytes: number;
  htmlAllowScripts: boolean;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000);
  const publicUrl = trimSlash(env.VERVE_PUBLIC_URL ?? `http://localhost:${port}`);
  const apiTokens = (env.VERVE_API_TOKEN ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  if (apiTokens.length === 0) {
    throw new Error("VERVE_API_TOKEN is required (generate one with: openssl rand -hex 32)");
  }
  if (apiTokens.some((t) => t.length < 16)) {
    throw new Error("VERVE_API_TOKEN must be at least 16 characters");
  }
  return {
    port,
    host: env.HOST ?? "0.0.0.0",
    dataDir: env.VERVE_DATA_DIR ?? "./data",
    publicUrl,
    contentUrl: trimSlash(env.VERVE_CONTENT_URL || publicUrl),
    apiTokens,
    maxUploadBytes: Math.round(Number(env.VERVE_MAX_UPLOAD_MB ?? 20) * 1024 * 1024),
    htmlAllowScripts: (env.VERVE_HTML_ALLOW_SCRIPTS ?? "true").toLowerCase() !== "false",
  };
}
