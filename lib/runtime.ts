import { getDb } from "./db";
import { resendMailer } from "./email";
import type { IngestDeps } from "./ingest";
import { makeVerifier, resolveSecret } from "./recaptcha";
import { makeStore } from "./store";

const list = (v?: string) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Operator log: JSON line, event name and ids only. No field content ever. */
export const opLog = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...data }));

export async function ingestDeps(): Promise<IngestDeps> {
  const salt = process.env.IP_HASH_SALT;
  if (!salt && process.env.VERCEL_ENV === "production") throw new Error("IP_HASH_SALT is not set");
  return {
    store: makeStore(await getDb()),
    verifyCaptcha: makeVerifier(resolveSecret()),
    ipSalt: salt ?? "dev-only-salt",
    log: opLog,
  };
}

export async function workerDeps() {
  return {
    db: await getDb(),
    mailer: resendMailer(),
    overrideTo: list(process.env.NOTIFY_OVERRIDE_TO),
    alertTo: list(process.env.ALERT_EMAIL_TO),
    log: opLog,
  };
}
