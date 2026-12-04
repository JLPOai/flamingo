// Minimal DB interface so the same store runs on `postgres` (production) and PGlite (tests).
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R>;
}

let cached: Db | undefined;

export async function getDb(): Promise<Db> {
  if (cached) return cached;
  const url = process.env.SUPABASE_DB_URL;
  if (!url) throw new Error("SUPABASE_DB_URL is not set");
  const { default: postgres } = await import("postgres");
  // Greedy match so an unencoded '@' in the password cannot be mistaken for the host separator.
  const m = url.match(/^postgres(?:ql)?:\/\/([^:]+):(.*)@([^@/:]+)(?::(\d+))?\/([^?]+)/);
  if (!m) throw new Error("SUPABASE_DB_URL is not a postgres:// URL");
  const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const sql = postgres({ user: dec(m[1]), password: dec(m[2]), host: m[3], port: Number(m[4] ?? 5432), database: m[5], max: 3, prepare: false, ssl: "require" });
  const wrap = (s: ReturnType<typeof postgres>): Db => ({
    query: async <T>(text: string, params: unknown[] = []) =>
      (await s.unsafe(text, params as never[])) as unknown as T[],
    transaction: <R>(fn: (tx: Db) => Promise<R>) =>
      s.begin((t) => fn(wrap(t as unknown as ReturnType<typeof postgres>))) as unknown as Promise<R>,
  });
  cached = wrap(sql);
  return cached;
}
