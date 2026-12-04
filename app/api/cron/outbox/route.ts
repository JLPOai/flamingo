import { processOutbox } from "@/lib/outbox";
import { opLog, workerDeps } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Scheduled sweep. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  try {
    return Response.json(await processOutbox(await workerDeps()));
  } catch {
    opLog("outbox_error", {});
    return Response.json({ error: "WORKER_FAILED" }, { status: 500 });
  }
}
