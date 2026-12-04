import { beforeEach, describe, expect, it, vi } from "vitest";
import { ingest, MAX_BODY_BYTES, RATE_LIMIT_MAX, type IngestDeps } from "@/lib/ingest";
import { makeStore } from "@/lib/store";
import { makeVerifier, GOOGLE_TEST_SECRET } from "@/lib/recaptcha";
import { addKey, testDb } from "./helpers";
import type { Db } from "@/lib/db";

const okCaptcha = async () => ({ ok: true });
const good = { full_name: "Asha Rao", email: "asha@example.com", phone: "+91 98765 43210", country: "India", message: "Need help" };
const body = (o: Record<string, unknown> = {}) => JSON.stringify({ answers: good, captchaToken: "t", ...o });

let db: Db; let deps: IngestDeps; let sk: string; let pk: string; let logs: string[];

beforeEach(async () => {
  ({ db } = await testDb());
  logs = [];
  deps = { store: makeStore(db), verifyCaptcha: okCaptcha, ipSalt: "salt", log: (e, d) => logs.push(JSON.stringify({ e, d })) };
  sk = await addKey(db, "jurislpo", "secret");
  pk = await addKey(db, "jurislpo", "publishable");
  await db.query("update forms.sites set allowed_origins = array['https://jurislpo.com'] where id='jurislpo'");
  // A browser-reachable form that makes the platform verify reCAPTCHA itself (the seeded contact form
  // does not: the JurisLPO site verifies, since Google tokens are single-use).
  await db.query("insert into forms.forms (id, site_id, title, recipients) values ('contact-captcha','jurislpo','Contact','{}')");
  await db.query(`insert into forms.form_versions (form_id, version, schema) values ('contact-captcha', 1,
    '{"captcha": true, "fields": [{"key":"full_name","type":"text","max":200},{"key":"email","type":"email","max":320},
      {"key":"phone","type":"text","max":50},{"key":"country","type":"text","max":100},{"key":"message","type":"textarea","max":5000}]}'::jsonb)`);
});
const call = (rawBody: string, headers: Record<string, string | undefined> = { siteKey: sk, clientIp: "1.2.3.4" }, formId = "contact") =>
  ingest(deps, { formId, rawBody, headers });
const count = async () => (await db.query<{ n: number }>("select count(*)::int as n from forms.submissions"))[0].n;

describe("ingestion", () => {
  it("stores a valid submission and an outbox row in one go (201)", async () => {
    const r = await call(body());
    expect(r.status).toBe(201);
    expect(await count()).toBe(1);
    const o = await db.query<{ status: string }>("select status from forms.outbox_events");
    expect(o).toEqual([{ status: "PENDING" }]);
  });

  it("stores answers and metadata as JSON objects, not JSON strings (driver double-encoding regression)", async () => {
    await call(body());
    const r = await db.query<{ a: string; m: string; name: string }>(
      "select jsonb_typeof(answers) as a, jsonb_typeof(metadata) as m, answers->>'full_name' as name from forms.submissions");
    expect(r).toEqual([{ a: "object", m: "object", name: "Asha Rao" }]);
  });

  it("401 SITE_KEY_INVALID for a missing or unknown key", async () => {
    expect((await call(body(), {})).status).toBe(401);
    expect((await call(body(), { siteKey: "fp_sk_nope" })).body.error).toBe("SITE_KEY_INVALID");
    expect(await count()).toBe(0);
  });

  it("revoked keys stop working", async () => {
    await db.query("update forms.api_keys set revoked_at = now()");
    expect((await call(body())).status).toBe(401);
  });

  it("publishable keys are origin-locked; secret keys are not", async () => {
    expect((await call(body(), { siteKey: pk, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(body(), { siteKey: pk })).status).toBe(403);
    expect((await call(body(), { siteKey: pk, origin: "https://jurislpo.com" })).status).toBe(201);
    expect((await call(body(), { siteKey: sk, origin: "https://anything" })).status).toBe(201);
  });

  it("413 over the 16 KB cap", async () => {
    const r = await call(JSON.stringify({ answers: { message: "x".repeat(MAX_BODY_BYTES) } }));
    expect(r.status).toBe(413);
  });

  it("400 VALIDATION_FAILED lists field names only, never values", async () => {
    const r = await call(body({ answers: { ...good, email: "not-an-email", message: "x".repeat(5001) } }));
    expect(r.status).toBe(400);
    expect(r.body.fields).toEqual(expect.arrayContaining(["email", "message"]));
    expect(JSON.stringify(r.body)).not.toContain("not-an-email");
  });

  it("rejects unknown fields and malformed JSON", async () => {
    expect((await call(body({ answers: { ...good, admin: "1" } }))).status).toBe(400);
    expect((await call("{nope")).status).toBe(400);
  });

  it("accepts empty values, as in the JotForm history (Q32)", async () => {
    expect((await call(body({ answers: { full_name: "", email: "", phone: "", country: "", message: "" } }))).status).toBe(201);
  });

  it("honeypot: silent success, nothing stored", async () => {
    const r = await call(body({ website_hp: "http://spam" }));
    expect(r.status).toBe(201);
    expect(r.body.id).toBeNull();
    expect(await count()).toBe(0);
  });

  it("403 CAPTCHA_FAILED when verification fails; nothing stored", async () => {
    deps.verifyCaptcha = async () => ({ ok: false, code: "invalid-input-response" });
    const r = await call(body(), undefined, "contact-captcha");
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("CAPTCHA_FAILED");
    expect(await count()).toBe(0);
  });

  it("does not call Google for a form with captcha off (the site already verified the single-use token)", async () => {
    deps.verifyCaptcha = async () => { throw new Error("must not be called"); };
    expect((await call(body())).status).toBe(201);
  });

  it("429 after the rate limit, per IP", async () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) expect((await call(body())).status).toBe(201);
    expect((await call(body())).status).toBe(429);
    expect((await call(body(), { siteKey: sk, clientIp: "9.9.9.9" })).status).toBe(201);
  });

  it("idempotent on submissionToken: a double tap makes one lead (200 duplicate)", async () => {
    const t = "3f1c2d6e-8a4b-4c1d-9e2f-0a1b2c3d4e5f";
    const a = await call(body({ submissionToken: t }));
    const b = await call(body({ submissionToken: t }));
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.id).toBe(a.body.id);
    expect(await count()).toBe(1);
    expect((await db.query("select 1 from forms.outbox_events")).length).toBe(1);
  });

  it("tenant isolation: another site's key cannot reach this site's form", async () => {
    await db.query("update forms.sites set is_active = true where id='crossventura'");
    const other = await addKey(db, "crossventura", "secret");
    const r = await call(body(), { siteKey: other, clientIp: "5.5.5.5" });
    expect(r.status).toBe(404);
    expect(await count()).toBe(0);
  });

  it("site_id comes from the key, not the body", async () => {
    await call(body({ site_id: "crossventura", siteId: "crossventura" }));
    const s = await db.query<{ site_id: string }>("select site_id from forms.submissions");
    expect(s).toEqual([{ site_id: "jurislpo" }]);
  });

  it("stores only a salted IP hash, never the raw IP", async () => {
    await call(body(), { siteKey: sk, clientIp: "203.0.113.77" });
    const dump = JSON.stringify(await db.query("select metadata from forms.submissions"))
      + JSON.stringify(await db.query("select ip_hash from forms.rate_limits"));
    expect(dump).not.toContain("203.0.113.77");
  });

  it("logs carry no field content", async () => {
    deps.verifyCaptcha = async () => ({ ok: false, code: "x" });
    await call(body(), undefined, "contact-captcha");
    await call(body({ answers: { ...good, email: "bad" } }));
    deps.verifyCaptcha = okCaptcha;
    await call(body());
    const all = logs.join("\n");
    for (const v of Object.values(good)) expect(all).not.toContain(v);
  });

  it("503 STORE_UNAVAILABLE when the database fails", async () => {
    deps.store = { ...deps.store, insertSubmission: async () => { throw new Error("db down"); } };
    const r = await call(body());
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("STORE_UNAVAILABLE");
  });
});

describe("recaptcha verifier", () => {
  it("posts the Google TEST secret and token to siteverify and reads success", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ success: true }))) as unknown as typeof fetch;
    const r = await makeVerifier(GOOGLE_TEST_SECRET, f)("tok", "1.2.3.4");
    expect(r.ok).toBe(true);
    const [url, init] = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(url).toBe("https://www.google.com/recaptcha/api/siteverify");
    expect(String(init.body)).toContain(`secret=${GOOGLE_TEST_SECRET}`);
  });
  it("fails closed: missing token, no secret, upstream error", async () => {
    expect((await makeVerifier("s")(undefined)).code).toBe("CAPTCHA_MISSING");
    expect((await makeVerifier(undefined)("t")).code).toBe("CAPTCHA_NOT_CONFIGURED");
    const boom = (async () => { throw new Error("net"); }) as unknown as typeof fetch;
    expect((await makeVerifier("s", boom)("t")).ok).toBe(false);
  });
});
