// Creates an API key for a site. The plaintext is printed ONCE; only its hash is stored.
// Usage: node scripts/create-key.mjs <siteId> <secret|publishable>
import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { loadEnv, pgOptions } from "./_env.mjs";

loadEnv();
const [siteId, type] = process.argv.slice(2);
if (!siteId || !["secret", "publishable"].includes(type)) throw new Error("usage: create-key <siteId> <secret|publishable>");
const key = `fp_${type === "secret" ? "sk" : "pk"}_${randomBytes(24).toString("base64url")}`;
const sql = postgres(pgOptions(process.env.SUPABASE_DB_URL));
await sql`insert into forms.api_keys (site_id, key_hash, type) values (${siteId}, ${createHash("sha256").update(key).digest("hex")}, ${type})`;
await sql.end();
console.log(`Key for ${siteId} (${type}). Store it now, it is not shown again:\n${key}`);
