import type { Db } from "../db";

export type Action = "view" | "export" | "delete";
export const PAGE_SIZE = 25;

export const recordAudit = (db: Db, actor: string, action: Action, target: string) =>
  db.query(`insert into forms.audit_log (actor, action, target) values ($1, $2, $3)`, [actor, action, target]);

/** Escapes LIKE wildcards so a search for "100%" matches literally. */
const likeEscape = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

export type Row = {
  id: string; site_id: string; form_id: string; created_at: string; source: string;
  name: string | null; email: string | null;
};

/** Staff only ever see sites they are a named reader of: `sites` comes from the session user, never the request. */
export async function listSubmissions(
  db: Db, actor: string, sites: string[], opts: { site?: string; q?: string; page?: number },
) {
  const scope = opts.site && sites.includes(opts.site) ? [opts.site] : sites;
  const q = opts.q?.trim();
  const page = Math.max(1, opts.page ?? 1);
  const where = `site_id = any($1) and deleted_at is null` + (q ? ` and answers::text ilike $2 escape '\\'` : "");
  const params: unknown[] = q ? [scope, `%${likeEscape(q)}%`] : [scope];

  const total = Number((await db.query<{ n: number }>(`select count(*)::int as n from forms.submissions where ${where}`, params))[0].n);
  const rows = await db.query<Row>(
    `select id, site_id, form_id, created_at::text as created_at, source,
            answers->>'full_name' as name, answers->>'email' as email
       from forms.submissions where ${where}
      order by created_at desc limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`,
    params,
  );
  await recordAudit(db, actor, "view", `list:${scope.join("+")}${q ? ":search" : ""}:p${page}`); // the search text itself is never stored
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), scope };
}

export async function getSubmission(db: Db, actor: string, sites: string[], id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await db.query<{ id: string; site_id: string; form_id: string; created_at: string; source: string;
    answers: Record<string, string>; metadata: Record<string, unknown> }>(
    `select id, site_id, form_id, created_at::text as created_at, source, answers, metadata
       from forms.submissions where id = $1 and site_id = any($2) and deleted_at is null`, [id, sites]);
  if (!r[0]) return null;
  await recordAudit(db, actor, "view", `submission:${id}`);
  return r[0];
}

/** Spreadsheet formula injection: a cell starting with = + - @ (or tab/CR) is prefixed with an apostrophe. */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function exportCsv(db: Db, actor: string, sites: string[], site: string) {
  if (!sites.includes(site)) return null;
  const rows = await db.query<{ id: string; created_at: string; source: string; answers: Record<string, string> }>(
    `select id, created_at::text as created_at, source, answers from forms.submissions
      where site_id = $1 and deleted_at is null order by created_at desc`, [site]);
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.answers)))].sort();
  const lines = [["id", "created_at_utc", "source", ...keys].map(csvCell).join(",")];
  for (const r of rows) lines.push([r.id, r.created_at, r.source, ...keys.map((k) => r.answers[k] ?? "")].map(csvCell).join(","));
  await recordAudit(db, actor, "export", `export:${site}:${rows.length}`);
  return { csv: lines.join("\r\n") + "\r\n", count: rows.length };
}
