import { after } from "next/server";
import { ingest } from "@/lib/ingest";
import { opLog, ingestDeps, workerDeps } from "@/lib/runtime";
import { processOutbox } from "@/lib/outbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ formId: string }> }) {
  const { formId } = await ctx.params;
  const rawBody = await req.text();
  let result;
  try {
    result = await ingest(await ingestDeps(), {
      formId,
      rawBody,
      headers: {
        siteKey: req.headers.get("x-site-key") ?? undefined,
        origin: req.headers.get("origin") ?? undefined,
        // Server callers (the JurisLPO adapter) forward the visitor IP in x-client-ip.
        clientIp: req.headers.get("x-client-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? undefined,
      },
    });
  } catch {
    opLog("unhandled", { route: "submissions" });
    result = { status: 503, body: { error: "STORE_UNAVAILABLE" } };
  }

  // Send notifications right after the response; the scheduled sweep retries anything that fails.
  if (result.status === 201) {
    after(async () => {
      try { await processOutbox(await workerDeps()); } catch { opLog("outbox_error", {}); }
    });
  }
  return Response.json(result.body, { status: result.status });
}
