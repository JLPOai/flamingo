import type { Db } from "./db";
import type { FormSchema } from "./formschema";

export type KeyRecord = { siteId: string; type: "secret" | "publishable"; allowedOrigins: string[] };
export type FormRecord = { formId: string; version: number; schema: FormSchema; recipients: string[] };

export interface Store {
  findKey(keyHash: string): Promise<KeyRecord | null>;
  getForm(siteId: string, formId: string): Promise<FormRecord | null>;
  /** Fixed-window counter; returns the count including this hit. */
  hitRateLimit(siteId: string, ipHash: string, windowSeconds: number): Promise<number>;
  /** Inserts the submission and its outbox row in ONE transaction. */
  insertSubmission(s: {
    siteId: string; formId: string; version: number; token: string | null;
    answers: Record<string, string>; metadata: Record<string, unknown>;
  }): Promise<{ id: string; duplicate: boolean }>;
}

export function makeStore(db: Db): Store {
  return {
    async findKey(keyHash) {
      const r = await db.query<{ site_id: string; type: "secret" | "publishable"; allowed_origins: string[] }>(
        `select k.site_id, k.type, s.allowed_origins
           from forms.api_keys k join forms.sites s on s.id = k.site_id
          where k.key_hash = $1 and k.revoked_at is null and s.is_active`,
        [keyHash],
      );
      return r[0] ? { siteId: r[0].site_id, type: r[0].type, allowedOrigins: r[0].allowed_origins } : null;
    },

    async getForm(siteId, formId) {
      const r = await db.query<{ version: number; schema: FormSchema; recipients: string[] }>(
        `select f.current_version as version, v.schema, f.recipients
           from forms.forms f
           join forms.form_versions v on v.form_id = f.id and v.version = f.current_version
          where f.id = $1 and f.site_id = $2 and f.is_active`,
        [formId, siteId],
      );
      return r[0] ? { formId, version: r[0].version, schema: r[0].schema, recipients: r[0].recipients } : null;
    },

    async hitRateLimit(siteId, ipHash, windowSeconds) {
      const r = await db.query<{ count: number }>(
        `insert into forms.rate_limits (site_id, ip_hash, window_start, count)
         values ($1, $2, to_timestamp(floor(extract(epoch from now()) / $3::int) * $3::int), 1)
         on conflict (site_id, ip_hash, window_start)
         do update set count = forms.rate_limits.count + 1
         returning count`,
        [siteId, ipHash, windowSeconds],
      );
      return Number(r[0].count);
    },

    // JSON goes in as TEXT and is cast in SQL ($n::text::jsonb). A string bound straight to a jsonb parameter is
    // JSON-encoded a second time by the `postgres` driver and stored as a JSON string, not an object.
    async insertSubmission(s) {
      return db.transaction(async (tx) => {
        const ins = await tx.query<{ id: string }>(
          `insert into forms.submissions (site_id, form_id, form_version, submission_token, answers, metadata, source)
           values ($1, $2, $3, $4, $5::text::jsonb, $6::text::jsonb, 'live')
           on conflict (submission_token) do nothing
           returning id`,
          [s.siteId, s.formId, s.version, s.token, JSON.stringify(s.answers), JSON.stringify(s.metadata)],
        );
        if (!ins[0]) {
          const ex = await tx.query<{ id: string }>(
            `select id from forms.submissions where submission_token = $1 and site_id = $2`,
            [s.token, s.siteId],
          );
          return { id: ex[0]?.id ?? "", duplicate: true };
        }
        await tx.query(`insert into forms.outbox_events (submission_id, type) values ($1, 'notify_recipients')`, [ins[0].id]);
        return { id: ins[0].id, duplicate: false };
      });
    },
  };
}
