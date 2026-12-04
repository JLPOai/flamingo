// Imports the encrypted JotForm export into forms.submissions (Technical Plan v1.2 §5).
// Usage: node scripts/import-jotform.mjs <export.json.dpapi> [--apply]
//
// Default is a DRY RUN: decrypts in memory, maps, validates, prints counts only.
// --apply needs SUPABASE_DB_URL. Idempotent on (source, external_id). Imported rows create NO outbox row,
// so they send no notifications. Never prints submission content.
//
// The export is encrypted with Windows DPAPI (current user), so this must run as the same Windows user.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import postgres from "postgres";
import { loadEnv, pgOptions } from "./_env.mjs";

loadEnv();
const [file] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const apply = process.argv.includes("--apply");
if (!file) throw new Error("usage: import-jotform.mjs <export.json.dpapi> [--apply]");

function unprotect(buf) {
  const ps = [
    "Add-Type -AssemblyName System.Security",
    "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))",
  ].join(";");
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    input: buf.toString("base64"), encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error("DPAPI decrypt failed (run as the Windows user who created the export)");
  return Buffer.from(r.stdout.trim(), "base64");
}

/** JotForm reports account-local time; the API default is US Eastern (UNVERIFIED, see reconciliation note). */
function easternToUtc(s) {
  const [d, t] = s.split(" ");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi, se] = t.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, da, h, mi, se);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const offsetAt = (ms) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc);
  return new Date(utc);
}

const NAME_TO_KEY = { name: "full_name", email: "email", phoneNumber: "phone", country: "country", message: "message" };
const exp = JSON.parse(unprotect(readFileSync(file)).toString("utf8"));
const qname = Object.fromEntries(Object.entries(exp.questions).map(([id, q]) => [id, q.name]));

const rows = exp.submissions.map((s) => {
  const answers = {};
  for (const [qid, a] of Object.entries(s.answers ?? {})) {
    const key = NAME_TO_KEY[qname[qid]];
    if (!key) continue;
    answers[key] = typeof a.answer === "string" ? a.answer : JSON.stringify(a.answer ?? "");
  }
  return { id: s.id, answers, createdAt: easternToUtc(s.created_at), raw: s.created_at };
});
if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new Error("duplicate JotForm ids in export");

// Imported answers must fit the stored schema's limits, or the live form and the history would disagree.
const MAX = { full_name: 200, email: 320, phone: 50, country: 100, message: 5000 };
const tooLong = Object.keys(MAX).flatMap((k) => rows.filter((r) => (r.answers[k] ?? "").length > MAX[k]).map(() => k));
console.log("rows to import:", rows.length, "| over schema limit:", tooLong.length ? tooLong : "none");
console.log("empty values:", Object.fromEntries(Object.keys(MAX).map((k) => [k, rows.filter((r) => !(r.answers[k] ?? "").trim()).length])));
console.log("created_at (UTC) range:", rows.map((r) => r.createdAt.toISOString()).sort().at(0), "->", rows.map((r) => r.createdAt.toISOString()).sort().at(-1));
if (!apply) { console.log("DRY RUN: nothing written."); process.exit(0); }

const sql = postgres(pgOptions(process.env.SUPABASE_DB_URL));
try {
  let inserted = 0;
  await sql.begin(async (tx) => {
    for (const r of rows) {
      const res = await tx`
        insert into forms.submissions (site_id, form_id, form_version, answers, metadata, source, external_id, created_at)
        values ('jurislpo', 'contact', 1, ${tx.json(r.answers)}, ${tx.json({ jotform_form_id: exp.form_id, jotform_created_at_raw: r.raw, tz_assumed: "America/New_York" })},
                'jotform_import', ${r.id}, ${r.createdAt})
        on conflict (source, external_id) do nothing returning id`;
      inserted += res.length;
    }
  });
  const [{ n }] = await sql`select count(*)::int as n from forms.submissions where source = 'jotform_import' and site_id = 'jurislpo'`;
  console.log(`inserted ${inserted}, jotform_import rows now ${n}, expected ${rows.length}, match=${n === rows.length}`);
  const [{ o }] = await sql`select count(*)::int as o from forms.outbox_events`;
  console.log("outbox rows (must be 0 from an import):", o);
} finally {
  await sql.end();
}
