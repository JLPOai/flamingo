import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { parseUsers, SESSION_COOKIE, verifySession, type AdminUser } from "./auth";

/** The signed-in named reader, or a redirect to the login page. */
export async function requireAdmin(): Promise<AdminUser> {
  const name = verifySession((await cookies()).get(SESSION_COOKIE)?.value, process.env.ADMIN_SESSION_SECRET);
  const user = parseUsers(process.env.ADMIN_USERS).find((u) => u.name === name);
  if (!user) redirect("/admin/login");
  return user;
}

/** Same check for route handlers: null instead of a redirect. */
export async function currentAdmin(req: Request): Promise<AdminUser | null> {
  const raw = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  const name = verifySession(raw, process.env.ADMIN_SESSION_SECRET);
  return parseUsers(process.env.ADMIN_USERS).find((u) => u.name === name) ?? null;
}
