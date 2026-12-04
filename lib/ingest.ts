import { compileSchema, failedFields } from "./formschema";
import { hashIp, sha256 } from "./hash";
import type { CaptchaVerifier } from "./recaptcha";
import type { Store } from "./store";

export const MAX_BODY_BYTES = 16 * 1024;
export const RATE_LIMIT_MAX = 10;
export const RATE_LIMIT_WINDOW_S = 600;

/** Error contract, Technical Plan v1.2 §4 (Figure 4). */
export type ErrorCode =
  | "VALIDATION_FAILED" | "SITE_KEY_INVALID" | "ORIGIN_NOT_ALLOWED" | "FORM_NOT_FOUND"
  | "CAPTCHA_FAILED" | "PAYLOAD_TOO_LARGE" | "RATE_LIMITED" | "STORE_UNAVAILABLE";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400, FORM_NOT_FOUND: 404, SITE_KEY_INVALID: 401, ORIGIN_NOT_ALLOWED: 403,
  CAPTCHA_FAILED: 403, PAYLOAD_TOO_LARGE: 413, RATE_LIMITED: 429, STORE_UNAVAILABLE: 503,
};

export type IngestInput = {
  formId: string;
  rawBody: string;
  headers: { siteKey?: string; origin?: string; clientIp?: string };
};
export type IngestResult = { status: number; body: Record<string, unknown> };
export type IngestDeps = {
  store: Store;
  verifyCaptcha: CaptchaVerifier;
  ipSalt: string;
  /** Operator log. Receives codes and ids only, never field content. */
  log?: (event: string, data: Record<string, unknown>) => void;
};

const err = (code: ErrorCode, extra: Record<string, unknown> = {}): IngestResult => ({
  status: STATUS[code], body: { error: code, ...extra },
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function ingest(deps: IngestDeps, input: IngestInput): Promise<IngestResult> {
  const log = deps.log ?? (() => {});
  const { store } = deps;

  // 1. Site key -> site. site_id comes from the key and nowhere else.
  if (!input.headers.siteKey) return err("SITE_KEY_INVALID");
  let key;
  try {
    key = await store.findKey(sha256(input.headers.siteKey));
  } catch {
    log("store_error", { stage: "findKey" });
    return err("STORE_UNAVAILABLE");
  }
  if (!key) {
    log("site_key_invalid", { keyPrefix: input.headers.siteKey.slice(0, 8) });
    return err("SITE_KEY_INVALID");
  }

  // 2. Origin allowlist. Publishable (browser) keys are origin-locked; secret keys are server callers.
  if (key.type === "publishable" && !(input.headers.origin && key.allowedOrigins.includes(input.headers.origin))) {
    return err("ORIGIN_NOT_ALLOWED");
  }

  // 3. Body size cap.
  if (Buffer.byteLength(input.rawBody, "utf8") > MAX_BODY_BYTES) return err("PAYLOAD_TOO_LARGE");

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(input.rawBody);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    payload = parsed as Record<string, unknown>;
  } catch {
    return err("VALIDATION_FAILED", { fields: ["_body"] });
  }
  const { answers, captchaToken, submissionToken, website_hp } = payload as {
    answers?: unknown; captchaToken?: unknown; submissionToken?: unknown; website_hp?: unknown;
  };

  // 4. Honeypot: a filled hidden field is a bot. Answer as if it worked, store nothing.
  if (typeof website_hp === "string" && website_hp.trim() !== "") {
    log("honeypot", { siteId: key.siteId });
    return { status: 201, body: { ok: true, id: null } };
  }

  // 5. Rate limit per site + salted IP hash.
  const ipHash = hashIp(input.headers.clientIp ?? "unknown", deps.ipSalt);
  try {
    const n = await store.hitRateLimit(key.siteId, ipHash, RATE_LIMIT_WINDOW_S);
    if (n > RATE_LIMIT_MAX) {
      log("rate_limited", { siteId: key.siteId, ipHash: ipHash.slice(0, 12) });
      return err("RATE_LIMITED");
    }
  } catch {
    log("store_error", { stage: "rateLimit" });
    return err("STORE_UNAVAILABLE");
  }

  // 6. Form lookup is scoped to the key's site, so another site's form is simply not found.
  let form;
  try {
    form = await store.getForm(key.siteId, input.formId);
  } catch {
    log("store_error", { stage: "getForm" });
    return err("STORE_UNAVAILABLE");
  }
  if (!form) return err("FORM_NOT_FOUND");

  // 7. reCAPTCHA siteverify, if the form requires it.
  if (form.schema.captcha) {
    const c = await deps.verifyCaptcha(typeof captchaToken === "string" ? captchaToken : undefined, input.headers.clientIp);
    if (!c.ok) {
      log("captcha_failed", { siteId: key.siteId, code: c.code });
      return err("CAPTCHA_FAILED");
    }
  }

  // 8. Schema-compiled validation. Field names only in the response.
  const parsed = compileSchema(form.schema).safeParse(answers ?? {});
  if (!parsed.success) return err("VALIDATION_FAILED", { fields: failedFields(parsed.error) });

  const token = typeof submissionToken === "string" && UUID.test(submissionToken) ? submissionToken : null;
  if (submissionToken !== undefined && token === null) return err("VALIDATION_FAILED", { fields: ["submissionToken"] });

  // 9. One transaction: submission + outbox row. The commit is the success signal.
  try {
    const r = await store.insertSubmission({
      siteId: key.siteId, formId: form.formId, version: form.version, token,
      answers: parsed.data as Record<string, string>,
      metadata: { ipHash, origin: input.headers.origin ?? null },
    });
    log(r.duplicate ? "duplicate" : "stored", { siteId: key.siteId, submissionId: r.id });
    return { status: r.duplicate ? 200 : 201, body: { ok: true, id: r.id, ...(r.duplicate ? { duplicate: true } : {}) } };
  } catch {
    log("store_error", { stage: "insert" });
    return err("STORE_UNAVAILABLE");
  }
}
