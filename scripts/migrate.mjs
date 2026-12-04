// Applies migrations/*.sql in order. Idempotent (the SQL is re-runnable).
// Usage: node scripts/migrate.mjs            -> applies to SUPABASE_DB_URL
//        node scripts/migrate.mjs --dry-run  -> lists files only
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";
import { loadEnv, pgOptions } from "./_env.mjs";

loadEnv();
const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();
if (process.argv.includes("--dry-run")) {
  console.log("would apply:", files.join(", "));
  process.exit(0);
}
if (!process.env.SUPABASE_DB_URL) throw new Error("SUPABASE_DB_URL is not set");
const sql = postgres(pgOptions(process.env.SUPABASE_DB_URL));
for (const f of files) {
  await sql.unsafe(readFileSync(`migrations/${f}`, "utf8"));
  console.log("applied", f);
}
const t = await sql`select count(*)::int as n from information_schema.tables where table_schema = 'forms'`;
console.log("tables in schema forms:", t[0].n);
await sql.end();
