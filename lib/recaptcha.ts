// Google's official reCAPTCHA v2 TEST secret: always verifies. Safe for dev/Preview only.
// https://developers.google.com/recaptcha/docs/faq#id-like-to-run-automated-tests-with-recaptcha.-what-should-i-do
export const GOOGLE_TEST_SECRET = "6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe";

export type CaptchaResult = { ok: boolean; code?: string };
export type CaptchaVerifier = (token: string | undefined, remoteIp?: string) => Promise<CaptchaResult>;

export function resolveSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.RECAPTCHA_SECRET_KEY) return env.RECAPTCHA_SECRET_KEY;
  // Production must be configured explicitly; the test secret is never used there.
  return env.VERCEL_ENV === "production" || env.NODE_ENV === "production" ? undefined : GOOGLE_TEST_SECRET;
}

export function makeVerifier(secret: string | undefined, fetchImpl: typeof fetch = fetch): CaptchaVerifier {
  return async (token, remoteIp) => {
    if (!secret) return { ok: false, code: "CAPTCHA_NOT_CONFIGURED" };
    if (!token) return { ok: false, code: "CAPTCHA_MISSING" };
    try {
      const body = new URLSearchParams({ secret, response: token });
      if (remoteIp) body.set("remoteip", remoteIp);
      const res = await fetchImpl("https://www.google.com/recaptcha/api/siteverify", { method: "POST", body });
      if (!res.ok) return { ok: false, code: "CAPTCHA_UPSTREAM" };
      const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
      return data.success ? { ok: true } : { ok: false, code: data["error-codes"]?.[0] ?? "CAPTCHA_REJECTED" };
    } catch {
      return { ok: false, code: "CAPTCHA_UPSTREAM" };
    }
  };
}
