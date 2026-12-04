export type Mail = { to: string[]; subject: string; text: string; replyTo?: string };
export type Mailer = (m: Mail) => Promise<void>;

/** Resend REST sender. Vendor and cost are Gate G1 (D-2); swap this one function to change provider. */
export function resendMailer(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Mailer {
  return async (m) => {
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) throw new MailError("EMAIL_NOT_CONFIGURED");
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: m.to, subject: m.subject, text: m.text, reply_to: m.replyTo }),
    });
    if (!res.ok) throw new MailError(`EMAIL_HTTP_${res.status}`);
  };
}

export class MailError extends Error {
  constructor(public code: string) { super(code); }
}
