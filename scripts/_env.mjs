import { readFileSync, existsSync } from "node:fs";

/**
 * Postgres connection options from a URL, tolerating an unencoded '@' in the password
 * (greedy match: the host is whatever follows the LAST '@'). Never logs the URL.
 */
export function pgOptions(url) {
  const m = url.match(/^postgres(?:ql)?:\/\/([^:]+):(.*)@([^@/:]+)(?::(\d+))?\/([^?]+)/);
  if (!m) throw new Error("SUPABASE_DB_URL is not a postgres:// URL (host and port are not shown on purpose)");
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  return { user: dec(m[1]), password: dec(m[2]), host: m[3], port: Number(m[4] ?? 5432), database: m[5], ssl: "require", max: 1 };
}

/** Loads KEY=VALUE lines from the first env file found. Never prints values. */
export function loadEnv() {
  const candidates = [process.env.ENV_FILE, ".env"].filter(Boolean);
  const file = candidates.find((p) => existsSync(p));
  if (!file) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
