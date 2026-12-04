import Link from "next/link";
import { notFound } from "next/navigation";
import { getSubmission } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/admin/session";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function Submission({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAdmin();
  const s = await getSubmission(await getDb(), user.name, user.sites, (await params).id);
  if (!s) notFound();
  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 720, margin: "0 auto", padding: 16 }}>
      <p><Link href="/admin">Back</Link></p>
      <h1>{s.site_id} / {s.form_id}</h1>
      <p>Received {s.created_at} UTC · source {s.source}</p>
      <dl>
        {Object.entries(s.answers).map(([k, v]) => (
          <div key={k} style={{ marginBottom: 12 }}>
            <dt style={{ fontWeight: 600 }}>{k}</dt>
            <dd style={{ margin: 0, whiteSpace: "pre-wrap" }}>{v}</dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
