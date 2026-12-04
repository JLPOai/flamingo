import type { Db } from "./db";
import { MailError, type Mailer } from "./email";

export const MAX_ATTEMPTS = 5;

/** Exponential backoff with jitter: 30s, 60s, 120s, ... capped at 1h. */
export function backoffSeconds(attempts: number, rand: () => number = Math.random): number {
  const base = Math.min(30 * 2 ** Math.max(attempts - 1, 0), 3600);
  return Math.round(base * (0.75 + rand() * 0.5));
}

type Claimed = {
  id: string; attempts: number; answers: Record<string, string>; created_at: string;
  recipients: string[]; title: string; site_id: string; form_id: string; submission_id: string;
};

const LABELS: Record<string, string> = {
  full_name: "Name", email: "Email", phone: "Phone", country: "Country", message: "Message",
};

/** Plain text only, so there is nothing to escape into HTML. Content goes to named recipients only, never to logs. */
export function buildEmail(c: Pick<Claimed, "answers" | "title" | "created_at" | "site_id">) {
  const a = c.answers;
  const lines = Object.entries(a).map(([k, v]) => `${LABELS[k] ?? k}: ${v}`);
  return {
    subject: `Re: ${c.title} - ${a.full_name || "New enquiry"}`,
    text: [`New ${c.title} submission from ${c.site_id}`, `Received: ${c.created_at}`, "", ...lines].join("\n"),
    replyTo: a.email || undefined,
  };
}

export type WorkerDeps = {
  db: Db;
  mailer: Mailer;
  /** While in dual mode the real recipients must not get duplicates: send to Sid instead. */
  overrideTo?: string[];
  alertTo?: string[];
  log?: (event: string, data: Record<string, unknown>) => void;
  now?: () => Date;
  rand?: () => number;
};

/** Claims due rows, sends, and records the outcome. Returns counts. Safe to run concurrently (SKIP LOCKED). */
export async function processOutbox(deps: WorkerDeps, batch = 10) {
  const log = deps.log ?? (() => {});
  const out = { sent: 0, retried: 0, dead: 0 };

  await deps.db.transaction(async (tx) => {
    const rows = await tx.query<Claimed>(
      `select o.id, o.attempts, o.submission_id, s.answers, s.created_at::text as created_at, s.site_id, s.form_id,
              f.recipients, f.title
         from forms.outbox_events o
         join forms.submissions s on s.id = o.submission_id
         join forms.forms f on f.id = s.form_id
        where o.status = 'PENDING' and o.next_attempt_at <= now() and s.deleted_at is null
        order by o.next_attempt_at
        limit $1
        for update of o skip locked`,
      [batch],
    );

    for (const c of rows) {
      const to = deps.overrideTo?.length ? deps.overrideTo : c.recipients;
      let code: string | null = null;
      if (!to.length) code = "NO_RECIPIENTS";
      else {
        try {
          await deps.mailer({ to, ...buildEmail(c) });
        } catch (e) {
          code = e instanceof MailError ? e.code : "EMAIL_SEND_FAILED";
        }
      }

      if (!code) {
        await tx.query(`update forms.outbox_events set status='SENT', attempts=attempts+1, last_error_code=null where id=$1`, [c.id]);
        out.sent++;
        continue;
      }
      const attempts = c.attempts + 1;
      // A missing recipient list will not fix itself: dead-letter at once.
      if (attempts >= MAX_ATTEMPTS || code === "NO_RECIPIENTS") {
        await tx.query(`update forms.outbox_events set status='DEAD', attempts=$2, last_error_code=$3 where id=$1`, [c.id, attempts, code]);
        out.dead++;
        log("outbox_dead", { outboxId: c.id, submissionId: c.submission_id, code });
        if (deps.alertTo?.length) {
          await deps.mailer({
            to: deps.alertTo,
            subject: "[forms-platform] Notification DEAD",
            text: `Outbox ${c.id} for submission ${c.submission_id} (site ${c.site_id}) failed ${attempts} times: ${code}.\nThe enquiry is stored; open the admin console to read it.`,
          }).catch(() => log("alert_failed", { outboxId: c.id }));
        }
      } else {
        await tx.query(
          `update forms.outbox_events set attempts=$2, last_error_code=$3, next_attempt_at = now() + make_interval(secs => $4::double precision) where id=$1`,
          [c.id, attempts, code, backoffSeconds(attempts, deps.rand)],
        );
        out.retried++;
        log("outbox_retry", { outboxId: c.id, attempts, code });
      }
    }
  });
  return out;
}
