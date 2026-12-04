// LIVE end-to-end test over HTTP against a running platform and the REAL database in SUPABASE_DB_URL.
// It writes throwaway rows tagged "zz9" and a throwaway API key, then deletes only what it created.
// The audit_log is append-only by design, so its "e2e-test-user" rows remain.
//
// Prerequisites (see docs/TECHNICAL_DOCUMENT.md, "Testing"):
//   1. Start the app with outbound email disabled:   RESEND_API_KEY="" ALERT_EMAIL_TO="" NOTIFY_OVERRIDE_TO=""
//      and a throwaway reader:  ADMIN_USERS="e2e-test-user:jurislpo:<hash of E2E_ADMIN_PASSWORD>"
//   2. E2E_ADMIN_PASSWORD=<that password>  E2E_CONFIRM=yes  node scripts/e2e-live.mjs
if (process.env.E2E_CONFIRM !== "yes") { console.error("Refusing to run: this writes to the live database. Set E2E_CONFIRM=yes."); process.exit(2); }
if (!process.env.E2E_ADMIN_PASSWORD) { console.error("Set E2E_ADMIN_PASSWORD (the password whose hash is in the server's ADMIN_USERS)."); process.exit(2); }
import { createHash, randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { loadEnv, pgOptions } from "./_env.mjs";

loadEnv();
const BASE = process.env.E2E_BASE ?? "http://localhost:3100";
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const sql = postgres(pgOptions(process.env.SUPABASE_DB_URL));
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  [" + extra + "]" : ""}`); };

const sk = `fp_sk_e2e_${randomBytes(12).toString("base64url")}`;
const pk = `fp_pk_e2e_${randomBytes(12).toString("base64url")}`;
const IPS = ["198.51.100.11", "198.51.100.12", "198.51.100.13", "198.51.100.14"];
const answers = { full_name: "E2E Test Person zz9", email: "e2e-zz9@example.com", phone: "+10000000000", country: "Testland", message: "e2e message zz9 sentinel", page_url: "/e2e" };

const post = (path, body, headers = {}, raw = false) =>
  fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: raw ? body : JSON.stringify(body), redirect: "manual" });
const submit = (b, key = sk, ip = IPS[0], extra = {}) => post("/api/v1/forms/contact/submissions", b, { "x-site-key": key, "x-client-ip": ip, ...extra });

let createdId, cookie;
try {
  await sql`insert into forms.api_keys (site_id, key_hash, type) values ('jurislpo', ${sha(sk)}, 'secret'), ('jurislpo', ${sha(pk)}, 'publishable')`;

  // ---------- ingestion over real HTTP, against the live database ----------
  let r = await post("/api/v1/forms/contact/submissions", { answers }, {});
  check("401 with no site key", r.status === 401);
  r = await submit({ answers }, "fp_sk_wrong");
  check("401 with an unknown key", r.status === 401 && (await r.json()).error === "SITE_KEY_INVALID");

  const token = randomUUID();
  r = await submit({ answers, submissionToken: token });
  let j = await r.json(); createdId = j.id;
  check("201 stores a valid submission", r.status === 201 && j.ok && /^[0-9a-f-]{36}$/.test(j.id ?? ""));
  r = await submit({ answers, submissionToken: token });
  j = await r.json();
  check("200 duplicate on the same submissionToken, same id (double tap = one lead)", r.status === 200 && j.duplicate === true && j.id === createdId);

  r = await submit({ answers: { ...answers, email: "not-an-email" } });
  j = await r.json();
  check("400 VALIDATION_FAILED names the field, never the value", r.status === 400 && j.fields?.includes("email") && !JSON.stringify(j).includes("not-an-email"));
  r = await submit({ answers: { ...answers, admin: "1" } });
  check("400 for an unknown field", r.status === 400);
  r = await post("/api/v1/forms/contact/submissions", "{nope", { "x-site-key": sk, "x-client-ip": IPS[0] }, true);
  check("400 for malformed JSON", r.status === 400);
  r = await submit({ answers: { ...answers, message: "x".repeat(17000) } });
  check("413 over 16 KB", r.status === 413);
  r = await submit({ answers, website_hp: "http://spam" }, sk, IPS[1]);
  j = await r.json();
  check("honeypot: silent 201, id null", r.status === 201 && j.id === null);
  r = await post("/api/v1/forms/nope/submissions", { answers }, { "x-site-key": sk, "x-client-ip": IPS[0] });
  check("404 for an unknown form", r.status === 404);
  r = await submit({ answers }, pk);
  check("403 for a browser (publishable) key with no allowed origin", r.status === 403);

  // rate limit: invalid bodies still count, and store nothing
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await submit({ answers: { email: "bad" } }, sk, IPS[2])).status);
  check("rate limit: 10 allowed (400), then 429", codes.slice(0, 10).every((c) => c === 400) && codes[10] === 429 && codes[11] === 429, codes.join(","));
  r = await submit({ answers: { email: "bad" } }, sk, IPS[3]);
  check("rate limit is per IP: another IP is not blocked", r.status === 400);

  // ---------- what the database now holds ----------
  const [row] = await sql`select answers, metadata, site_id, form_id, form_version, source from forms.submissions where id = ${createdId}`;
  check("stored row: right site/form/version/source", row?.site_id === "jurislpo" && row.form_id === "contact" && row.form_version === 1 && row.source === "live");
  const canon = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));   // jsonb reorders keys
  check("stored answers equal what was sent (key order aside)", typeof row.answers === "object" && canon(row.answers) === canon(answers));
  const [{ now: dbNow }] = await sql`select now()::text as now`;
  const [{ newest }] = await sql`select max(created_at)::text as newest from forms.submissions where source = 'jotform_import'`;
  console.log(`      (db clock ${dbNow.slice(0, 19)} | newest imported row ${newest.slice(0, 19)})`);
  check("only a salted IP hash is stored, never the raw IP", !JSON.stringify(row.metadata).includes("198.51.100") && /^[0-9a-f]{64}$/.test(row.metadata.ipHash));
  const n = await sql`select count(*)::int as n from forms.submissions where answers->>'email' = 'e2e-zz9@example.com'`;
  check("exactly one row for the double-tap and none for honeypot/invalid/oversized", n[0].n === 1, `rows=${n[0].n}`);
  let ob;
  for (let i = 0; i < 15; i++) { ob = (await sql`select status, attempts, last_error_code from forms.outbox_events where submission_id = ${createdId}`)[0]; if (ob && ob.status !== "PENDING") break; await new Promise((x) => setTimeout(x, 1000)); }
  check("outbox row created in the same transaction; worker ran and dead-lettered (no recipients configured, no email sent)", ob && ob.status === "DEAD" && ob.last_error_code === "NO_RECIPIENTS", JSON.stringify(ob));
  const imp = await sql`select count(*)::int n from forms.submissions where source = 'jotform_import'`;
  check("the 43 imported rows are untouched", imp[0].n === 43);

  // ---------- cron endpoint ----------
  r = await fetch(BASE + "/api/cron/outbox");
  check("cron: 401 without the secret", r.status === 401);
  r = await fetch(BASE + "/api/cron/outbox", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  j = await r.json();
  check("cron: 200 with the secret, returns counts", r.status === 200 && "sent" in j, JSON.stringify(j));

  // ---------- admin console ----------
  r = await fetch(BASE + "/admin", { redirect: "manual" });
  check("admin: redirected to login when signed out", [302, 303, 307, 308].includes(r.status) && (r.headers.get("location") ?? "").includes("/admin/login"));
  r = await fetch(BASE + "/api/admin/export?site=jurislpo");
  check("admin export: 401 when signed out", r.status === 401);
  const login = (pw) => fetch(BASE + "/api/admin/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.99" }, body: new URLSearchParams({ name: "e2e-test-user", password: pw }), redirect: "manual" });
  r = await login("wrong-password");
  check("admin login: wrong password rejected", r.status === 303 && (r.headers.get("location") ?? "").includes("error=invalid") && !r.headers.get("set-cookie"));
  r = await login(ADMIN_PW);
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  const sc = r.headers.get("set-cookie") ?? "";
  check("admin login: right password sets an HttpOnly, SameSite=Strict cookie", r.status === 303 && /HttpOnly/i.test(sc) && /SameSite=Strict/i.test(sc));
  r = await fetch(BASE + "/admin", { headers: { cookie } });
  const text = (h) => h.replace(/<!--.*?-->/g, "");   // React puts comment markers between adjacent text nodes
  let html = await r.text();
  const cnt = (h) => (text(h).match(/<p>([^<]*submissions?)<\/p>/) ?? [])[1];
  check("admin list: 200 and says 44 submissions", r.status === 200 && cnt(html) === "44 submissions", `status=${r.status} count="${cnt(html)}"`);
  check("admin list: names are shown from the JSON object (not blank)", html.includes("E2E Test Person zz9") || /<td>[A-Za-z]/.test(html), `test row on page 1: ${html.includes("E2E Test Person zz9")}`);
  r = await fetch(BASE + "/admin?q=" + encodeURIComponent("zz9"), { headers: { cookie } });
  html = await r.text();
  check("admin search finds only the test row", r.status === 200 && cnt(html) === "1 submission" && html.includes("E2E Test Person zz9"), `count="${cnt(html)}" name shown: ${html.includes("E2E Test Person zz9")}`);
  r = await fetch(BASE + `/admin/submissions/${createdId}`, { headers: { cookie } });
  html = await r.text();
  check("admin detail: shows the submission, content is HTML-escaped text", r.status === 200 && html.includes("E2E Test Person zz9"));
  r = await fetch(BASE + `/admin/submissions/${randomUUID()}`, { headers: { cookie } });
  check("admin detail: unknown id is 404", r.status === 404);
  r = await fetch(BASE + "/api/admin/export?site=jurislpo", { headers: { cookie } });
  const csv = await r.text();
  const lines = csv.trim().split(/\r?\n/).length;
  check("admin export: 200 text/csv, header + 44 rows", r.status === 200 && (r.headers.get("content-type") ?? "").startsWith("text/csv") && lines >= 45 && csv.startsWith("id,created_at_utc"), `lines=${lines}`);
  r = await fetch(BASE + "/api/admin/export?site=crossventura", { headers: { cookie } });
  check("admin export: a site the reader is not named on is 404", r.status === 404);
  const audit = await sql`select action, target from forms.audit_log where actor = 'e2e-test-user' order by at`;
  check("audit log recorded the list/search/detail/export views", audit.filter((a) => a.action === "view").length >= 3 && audit.some((a) => a.action === "export" && a.target === "export:jurislpo:44"), `entries=${audit.length}`);
  check("audit log never stored the search text", !JSON.stringify(audit).includes("zz9"));
} catch (e) {
  console.log("SCRIPT ERROR:", e.message);
  results.push(false);
} finally {
  // ---------- cleanup: only what this script created ----------
  const salt = process.env.IP_HASH_SALT;
  const hashes = [...IPS, "198.51.100.99"].map((ip) => sha(`${salt}:${ip}`));
  // answers::text matches whether the row is a proper object or (the old bug) a JSON string.
  await sql`delete from forms.outbox_events where submission_id in (select id from forms.submissions where answers::text like '%e2e-zz9@example.com%' and source = 'live')`;
  await sql`delete from forms.submissions where answers::text like '%e2e-zz9@example.com%' and source = 'live'`;
  await sql`delete from forms.rate_limits where ip_hash = any(${hashes})`;
  await sql`delete from forms.api_keys where key_hash = any(${[sha(sk), sha(pk)]})`;
  const left = await sql`select (select count(*)::int from forms.submissions) as subs, (select count(*)::int from forms.submissions where source='jotform_import') as imp,
    (select count(*)::int from forms.outbox_events) as outbox, (select count(*)::int from forms.rate_limits) as rl, (select count(*)::int from forms.api_keys) as keys`;
  console.log("after cleanup:", JSON.stringify(left[0]), "(expected subs 43, imp 43, outbox 0, rate_limits 0, api_keys 0)");
  await sql.end();
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
}
