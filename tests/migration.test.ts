import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers";

describe("migration 0001", () => {
  it("applies, is re-runnable, and seeds jurislpo + contact v1", async () => {
    const { pg, db } = await testDb();
    await pg.exec(readFileSync("migrations/0001_forms_platform.sql", "utf8")); // second run
    const sites = await db.query<{ id: string }>("select id from forms.sites order by id");
    expect(sites.map((s) => s.id)).toEqual(["crossventura", "jurislpo"]);
    const v = await db.query<{ schema: { fields: unknown[] } }>("select schema from forms.form_versions where form_id='contact'");
    expect(v).toHaveLength(1);
    expect(v[0].schema.fields).toHaveLength(6); // five fields + page_url
  });

  it("has RLS enabled and forced on all 8 tables", async () => {
    const { db } = await testDb();
    const r = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='forms' and c.relkind='r'`,
    );
    expect(r).toHaveLength(8);
    expect(r.every((t) => t.relrowsecurity && t.relforcerowsecurity)).toBe(true);
  });

  it("denies the anon and authenticated roles entirely", async () => {
    const { pg } = await testDb();
    for (const role of ["anon", "authenticated"]) {
      await pg.exec(`set role ${role}`);
      await expect(pg.query("select * from forms.submissions")).rejects.toThrow(/permission denied/i);
      await pg.exec("reset role");
    }
  });

  it("makes form_versions and audit_log immutable", async () => {
    const { db } = await testDb();
    await expect(db.query("update forms.form_versions set version = 9")).rejects.toThrow(/not allowed/);
    await db.query("insert into forms.audit_log (actor, action, target) values ('t','view','x')");
    await expect(db.query("delete from forms.audit_log")).rejects.toThrow(/not allowed/);
  });

  it("is idempotent on (source, external_id) for imports", async () => {
    const { db } = await testDb();
    const ins = () => db.query(
      `insert into forms.submissions (site_id, form_id, form_version, answers, source, external_id)
       values ('jurislpo','contact',1,'{}'::jsonb,'jotform_import','123') on conflict (source, external_id) do nothing`);
    await ins(); await ins();
    const n = await db.query<{ n: number }>("select count(*)::int as n from forms.submissions");
    expect(n[0].n).toBe(1);
  });
});
