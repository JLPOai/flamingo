import { createHash, randomBytes } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Salted hash of the visitor IP. The raw IP is never stored. */
export const hashIp = (ip: string, salt: string) => sha256(`${salt}:${ip}`);

export function newApiKey(type: "secret" | "publishable") {
  const key = `fp_${type === "secret" ? "sk" : "pk"}_${randomBytes(24).toString("base64url")}`;
  return { key, hash: sha256(key) };
}
