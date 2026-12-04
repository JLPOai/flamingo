import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import type { Db } from "@/lib/db";
import { newApiKey } from "@/lib/hash";

export async function testDb() {
  const pg = new PGlite();
  // Roles that exist on Supabase, so the migration's revoke path runs.
  await pg.exec("create role anon nologin; create role authenticated nologin;");
  const sql = readFileSync("migrations/0001_forms_platform.sql", "utf8");
  await pg.exec(sql);
  const wrap = (c: { query: PGlite["query"] }): Db => ({
    query: async <T>(text: string, params: unknown[] = []) => (await c.query(text, params)).rows as T[],
    transaction: (fn) => pg.transaction((tx) => fn(wrap(tx as never))),
  });
  return { pg, db: wrap(pg) };
}

/** Creates a key for a site and returns the plaintext (the DB only keeps the hash). */
export async function addKey(db: Db, siteId: string, type: "secret" | "publishable") {
  const { key, hash } = newApiKey(type);
  await db.query(`insert into forms.api_keys (site_id, key_hash, type) values ($1,$2,$3)`, [siteId, hash, type]);
  return key;
}
