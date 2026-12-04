import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export type AdminUser = { name: string; sites: string[]; hash: string };
export const SESSION_COOKIE = "fp_admin";
export const SESSION_TTL_S = 8 * 3600;

/**
 * ADMIN_USERS = "name:siteA,siteB:scrypt$salt$hash;name2:siteA:scrypt$salt$hash".
 * Named readers per site (D-5). Generate a hash with `node scripts/hash-password.mjs`.
 */
export function parseUsers(raw: string | undefined): AdminUser[] {
  return (raw ?? "").split(";").map((s) => s.trim()).filter(Boolean).flatMap((entry) => {
    const [name, sites, ...rest] = entry.split(":");
    const hash = rest.join(":");
    if (!name || !sites || !hash.startsWith("scrypt$")) return [];
    return [{ name, sites: sites.split(",").map((x) => x.trim()).filter(Boolean), hash }];
  });
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("base64url");
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString("base64url")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [, salt, hash] = stored.split("$");
  if (!salt || !hash) return false;
  const a = scryptSync(password, salt, 32);
  const b = Buffer.from(hash, "base64url");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Constant-ish work for unknown users too, so a response cannot reveal whether a name exists. */
const DUMMY = hashPassword("not-a-real-password");

export function authenticate(users: AdminUser[], name: string, password: string): AdminUser | null {
  const u = users.find((x) => x.name === name);
  const ok = verifyPassword(password, u?.hash ?? DUMMY);
  return u && ok ? u : null;
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const mac = (data: string, secret: string) => createHmac("sha256", secret).update(data).digest("base64url");

export function signSession(user: string, secret: string, now = Date.now(), ttlS = SESSION_TTL_S): string {
  const payload = b64(JSON.stringify({ u: user, exp: Math.floor(now / 1000) + ttlS }));
  return `${payload}.${mac(payload, secret)}`;
}

/** Returns the user name, or null if the cookie is forged, malformed or expired. */
export function verifySession(token: string | undefined, secret: string | undefined, now = Date.now()): string | null {
  if (!token || !secret) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(mac(payload, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const { u, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u: string; exp: number };
    return typeof u === "string" && exp > Math.floor(now / 1000) ? u : null;
  } catch {
    return null;
  }
}
