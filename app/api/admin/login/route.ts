import { authenticate, parseUsers, SESSION_COOKIE, SESSION_TTL_S, signSession } from "@/lib/admin/auth";
import { hashIp } from "@/lib/hash";
import { getDb } from "@/lib/db";
import { makeStore } from "@/lib/store";
import { opLog } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const back = (req: Request, error: string) =>
  new Response(null, { status: 303, headers: { Location: new URL(`/admin/login?error=${error}`, req.url).toString() } });

export async function POST(req: Request) {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 32) return back(req, "unavailable");

  const form = await req.formData();
  const name = String(form.get("name") ?? "");
  const password = String(form.get("password") ?? "");

  // Throttle guessing: 10 tries per 10 minutes per IP (salted hash), shared with the rate_limits table.
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    const n = await makeStore(await getDb()).hitRateLimit("admin-login", hashIp(ip, process.env.IP_HASH_SALT ?? "dev-only-salt"), 600);
    if (n > 10) { opLog("admin_login_throttled", {}); return back(req, "throttled"); }
  } catch {
    return back(req, "unavailable");
  }

  const user = authenticate(parseUsers(process.env.ADMIN_USERS), name, password);
  if (!user) { opLog("admin_login_failed", {}); return back(req, "invalid"); }

  const secure = process.env.VERCEL_ENV === "production" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      Location: new URL("/admin", req.url).toString(),
      "Set-Cookie": `${SESSION_COOKIE}=${signSession(user.name, secret)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_S}${secure}`,
    },
  });
}
