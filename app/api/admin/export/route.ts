import { currentAdmin } from "@/lib/admin/session";
import { exportCsv } from "@/lib/admin/queries";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/export?site=jurislpo. Only for sites the signed-in reader is named on. Audited. */
export async function GET(req: Request) {
  const user = await currentAdmin(req);
  if (!user) return new Response("Unauthorized", { status: 401 });
  const site = new URL(req.url).searchParams.get("site") ?? "";
  const out = await exportCsv(await getDb(), user.name, user.sites, site);
  if (!out) return new Response("Not found", { status: 404 });
  return new Response(out.csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${site}-submissions.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
