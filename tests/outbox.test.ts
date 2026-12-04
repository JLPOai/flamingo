import { beforeEach, describe, expect, it, vi } from "vitest";
import { backoffSeconds, buildEmail, MAX_ATTEMPTS, processOutbox } from "@/lib/outbox";
import { MailError, type Mail } from "@/lib/email";
import { makeStore } from "@/lib/store";
import { testDb } from "./helpers";
import type { Db } from "@/lib/db";

let db: Db;
const answers = { full_name: "Asha Rao", email: "asha@example.com", message: "hello" };

async function seed(recipients: string[] = ["ritu@example.com"]) {
  await db.query("update forms.forms set recipients = $1 where id='contact'", [recipients]);
  return makeStore(db).insertSubmission({ siteId: "jurislpo", formId: "contact", version: 1, token: null, answers, metadata: {} });
}
const outbox = async () => (await db.query<{ status: string; attempts: number; last_error_code: string | null }>(
  "select status, attempts, last_error_code from forms.outbox_events"))[0];
const makeNow = () => db.query("update forms.outbox_events set next_attempt_at = now() - interval '1 second'");

beforeEach(async () => { ({ db } = await testDb()); });

describe("backoff", () => {
  it("grows exponentially with bounded jitter and caps at about an hour", () => {
    expect(backoffSeconds(1, () => 0.5)).toBe(30);
    expect(backoffSeconds(2, () => 0.5)).toBe(60);
    expect(backoffSeconds(3, () => 0.5)).toBe(120);
    expect(backoffSeconds(20, () => 1)).toBeLessThanOrEqual(3600 * 1.25);
    expect(backoffSeconds(3, () => 0)).toBeLessThan(backoffSeconds(3, () => 1));
  });
});

describe("outbox worker", () => {
  it("sends once to the form's recipients, replies to the visitor, marks SENT", async () => {
    await seed();
    const sent: Mail[] = [];
    const r = await processOutbox({ db, mailer: async (m) => { sent.push(m); } });
    expect(r).toEqual({ sent: 1, retried: 0, dead: 0 });
    expect(sent[0].to).toEqual(["ritu@example.com"]);
    expect(sent[0].replyTo).toBe("asha@example.com");
    expect(sent[0].subject).toBe("Re: Contact - Asha Rao");
    expect(sent[0].text).toContain("hello");
    expect((await outbox()).status).toBe("SENT");
    expect(await processOutbox({ db, mailer: async () => { throw new Error("must not resend"); } })).toEqual({ sent: 0, retried: 0, dead: 0 });
  });

  it("override recipients win while in dual mode (no duplicates to the real list)", async () => {
    await seed();
    const sent: Mail[] = [];
    await processOutbox({ db, mailer: async (m) => { sent.push(m); }, overrideTo: ["sid@example.com"] });
    expect(sent[0].to).toEqual(["sid@example.com"]);
  });

  it("retries a provider failure with backoff, keeps the enquiry stored", async () => {
    await seed();
    const mailer = async () => { throw new MailError("EMAIL_HTTP_503"); };
    const r = await processOutbox({ db, mailer });
    expect(r.retried).toBe(1);
    expect(await outbox()).toEqual({ status: "PENDING", attempts: 1, last_error_code: "EMAIL_HTTP_503" });
    // not due again yet
    expect(await processOutbox({ db, mailer })).toEqual({ sent: 0, retried: 0, dead: 0 });
    expect((await db.query("select 1 from forms.submissions")).length).toBe(1);
  });

  it(`goes DEAD after ${MAX_ATTEMPTS} attempts and alerts`, async () => {
    await seed();
    const mails: Mail[] = [];
    const mailer = async (m: Mail) => { mails.push(m); if (!m.subject.startsWith("[forms-platform]")) throw new MailError("EMAIL_HTTP_500"); };
    for (let i = 0; i < MAX_ATTEMPTS; i++) { await makeNow(); await processOutbox({ db, mailer, alertTo: ["sid@example.com"] }); }
    expect((await outbox()).status).toBe("DEAD");
    const alert = mails.find((m) => m.subject.startsWith("[forms-platform]"))!;
    expect(alert.to).toEqual(["sid@example.com"]);
    expect(alert.text).not.toContain("Asha");   // alert has ids and codes, never content
    expect(alert.text).not.toContain("hello");
  });

  it("dead-letters at once when the form has no recipients", async () => {
    await seed([]);
    const r = await processOutbox({ db, mailer: async () => {}, alertTo: ["sid@example.com"] });
    expect(r.dead).toBe(1);
    expect((await outbox()).last_error_code).toBe("NO_RECIPIENTS");
  });

  it("logs ids and codes only", async () => {
    await seed();
    const log = vi.fn();
    await processOutbox({ db, mailer: async () => { throw new MailError("EMAIL_HTTP_500"); }, log });
    const all = JSON.stringify(log.mock.calls);
    expect(all).not.toContain("Asha");
    expect(all).not.toContain("hello");
  });

  it("skips soft-deleted submissions", async () => {
    await seed();
    await db.query("update forms.submissions set deleted_at = now()");
    expect(await processOutbox({ db, mailer: async () => { throw new Error("no"); } })).toEqual({ sent: 0, retried: 0, dead: 0 });
  });
});

describe("email body", () => {
  it("is plain text with labelled fields", () => {
    const e = buildEmail({ answers, title: "Contact", created_at: "2026-12-04", site_id: "jurislpo" });
    expect(e.text).toContain("Name: Asha Rao");
    expect(e.text).toContain("Email: asha@example.com");
  });
});
