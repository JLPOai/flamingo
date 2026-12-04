import Link from "next/link";
import { listSubmissions } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/admin/session";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function Admin({ searchParams }: { searchParams: Promise<{ site?: string; q?: string; page?: string }> }) {
  const user = await requireAdmin();
  const sp = await searchParams;
  const { rows, total, page, pages, scope } = await listSubmissions(await getDb(), user.name, user.sites, {
    site: sp.site, q: sp.q, page: Number(sp.page) || 1,
  });
  const qs = (p: number) => new URLSearchParams({ ...(sp.site ? { site: sp.site } : {}), ...(sp.q ? { q: sp.q } : {}), page: String(p) }).toString();

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "0 auto", padding: 16 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1>Submissions</h1>
        <form method="post" action="/api/admin/logout"><span>{user.name} </span><button type="submit">Sign out</button></form>
      </header>
      <form method="get" style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "12px 0" }}>
        <select name="site" defaultValue={sp.site ?? ""}>
          <option value="">All my sites</option>
          {user.sites.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <input name="q" defaultValue={sp.q ?? ""} placeholder="Search name, email, message" style={{ flex: 1, minWidth: 200 }} />
        <button type="submit">Search</button>
        {scope.length === 1 && <a href={`/api/admin/export?site=${encodeURIComponent(scope[0])}`}>Export CSV</a>}
      </form>
      <p>{total} submission{total === 1 ? "" : "s"}</p>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Received (UTC)</th><th align="left">Site</th><th align="left">Name</th><th align="left">Email</th><th align="left">Source</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} style={{ borderTop: "1px solid #ddd" }}>
              <td><Link href={`/admin/submissions/${r.id}`}>{r.created_at.slice(0, 16)}</Link></td>
              <td>{r.site_id}</td><td>{r.name ?? ""}</td><td>{r.email ?? ""}</td><td>{r.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <nav style={{ display: "flex", gap: 12, marginTop: 12 }}>
        {page > 1 && <Link href={`/admin?${qs(page - 1)}`}>Previous</Link>}
        <span>Page {page} of {pages}</span>
        {page < pages && <Link href={`/admin?${qs(page + 1)}`}>Next</Link>}
      </nav>
    </main>
  );
}
