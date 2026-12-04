// Prints an ADMIN_USERS hash for a password: node scripts/hash-password.mjs "the password"
import { randomBytes, scryptSync } from "node:crypto";
const pw = process.argv[2];
if (!pw || pw.length < 12) throw new Error("usage: hash-password.mjs <password of at least 12 characters>");
const salt = randomBytes(16).toString("base64url");
console.log(`scrypt$${salt}$${scryptSync(pw, salt, 32).toString("base64url")}`);
