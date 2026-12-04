import { beforeEach, describe, expect, it } from "vitest";
import { authenticate, hashPassword, parseUsers, signSession, verifyPassword, verifySession } from "@/lib/admin/auth";
import { csvCell, exportCsv, getSubmission, listSubmissions, PAGE_SIZE } from "@/lib/admin/queries";
import { testDb } from "./helpers";
import type { Db } from "@/lib/db";

const SECRET = "x".repeat(40);

describe("admin auth", () => {
  it("hashes and verifies passwords; wrong password fails", () => {
    const h = hashPassword("correct horse battery");
    expect(h).toMatch(/^scrypt\$/);
    expect(verifyPassword("correct horse battery", h)).toBe(true);
    expect(verifyPassword("wrong", h)).toBe(false);
    expect(hashPassword("same")).not.toBe(hashPassword("same")); // salted
  });

  it("parses named readers per site and ignores malformed entries", () => {
    const h = hashPassword("pw-pw-pw-pw-pw");
    const users = parseUsers(`ritu:jurislpo:${h};sid:jurislpo,crossventura:${h};broken;nohash:jurislpo:plain`);
    expect(users.map((u) => [u.name, u.sites])).toEqual([["ritu", ["jurislpo"]], ["sid", ["jurislpo", "crossventura"]]]);
  });

  it("authenticate: right pair works; wrong password and unknown user both fail", () => {
    const users = parseUsers(`ritu:jurislpo:${hashPassword("pw-pw-pw-pw-pw")}`);
    expect(authenticate(users, "ritu", "pw-pw-pw-pw-pw")?.name).toBe("ritu");
    expect(authenticate(users, "ritu", "nope")).toBeNull();
    expect(authenticate(users, "ghost", "pw-pw-pw-pw-pw")).toBeNull();
  });

  it("sessions: valid, tampered, wrong secret, expired", () => {
    const t = signSession("ritu", SECRET, 1_000_000);
    expect(verifySession(t, SECRET, 1_000_000 + 1000)).toBe("ritu");
    expect(verifySession(t.replace(/.$/, "A"), SECRET, 1_000_000)).toBeNull();
    expect(verifySession(t, "y".repeat(40), 1_000_000)).toBeNull();
    expect(verifySession(t, SECRET, 1_000_000 + 9 * 3600 * 1000)).toBeNull();
    expect(verifySession(undefined, SECRET)).toBeNull();
    expect(verifySession(t, undefined)).toBeNull();
    const forged = `${Buffer.from(JSON.stringify({ u: "sid", exp: 9999999999 })).toString("base64url")}.${t.split(".")[1]}`;
    expect(verifySession(forged, SECRET, 1_000_000)).toBeNull();
  });
});

describe("csv cells", () => {
  it("quotes, and neutralises spreadsheet formulas", () => {
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    for (const lead of ["=1+1", "+1", "-1", "@SUM(A1)"]) expect(csvCell(lead).startsWith("'")).toBe(true);
    expect(csvCell(null)).toBe("");
  });
});

describe("admin queries", () => {
  let db: Db;
  beforeEach(async () => {
    ({ db } = await testDb());
    await db.query("update forms.sites set is_active = true where id = 'crossventura'");
    await db.query("insert into forms.forms (id, site_id, title) values ('cv-contact','crossventura','Contact')");
    await db.query(`insert into forms.form_versions (form_id, version, schema) values ('cv-contact',1,'{"fields":[]}'::jsonb)`);
    const add = (site: string, form: string, a: object, src = "live") => db.query(
      `insert into forms.submissions (site_id, form_id, form_version, answers, source) values ($1,$2,1,$3::jsonb,$4)`,
      [site, form, JSON.stringify(a), src]);
    await add("jurislpo", "contact", { full_name: "Asha Rao", email: "asha@example.com", message: "100% sure" });
    await add("jurislpo", "contact", { full_name: "Bo Li", email: "bo@example.com", message: "hello" }, "jotform_import");
    await add("crossventura", "cv-contact", { full_name: "Secret CV Person", email: "cv@example.com" });
  });
  const audit = async () => db.query<{ actor: string; action: string; target: string }>("select actor, action, target from forms.audit_log order by at");

  it("a reader only ever sees the sites they are named on", async () => {
    const r = await listSubmissions(db, "ritu", ["jurislpo"], {});
    expect(r.total).toBe(2);
    expect(r.rows.every((x) => x.site_id === "jurislpo")).toBe(true);
    // asking for another site through the query string changes nothing
    const sneaky = await listSubmissions(db, "ritu", ["jurislpo"], { site: "crossventura" });
    expect(sneaky.rows.every((x) => x.site_id === "jurislpo")).toBe(true);
    expect(JSON.stringify(sneaky.rows)).not.toContain("Secret CV Person");
  });

  it("search matches literally (a % in the search is not a wildcard) and is case-insensitive", async () => {
    expect((await listSubmissions(db, "ritu", ["jurislpo"], { q: "100%" })).total).toBe(1);
    expect((await listSubmissions(db, "ritu", ["jurislpo"], { q: "%" })).total).toBe(1);
    expect((await listSubmissions(db, "ritu", ["jurislpo"], { q: "BO@EXAMPLE" })).total).toBe(1);
    expect((await listSubmissions(db, "ritu", ["jurislpo"], { q: "'; drop table forms.submissions;--" })).total).toBe(0);
    expect((await db.query("select 1 from forms.submissions")).length).toBe(3);
  });

  it("paginates", async () => {
    for (let i = 0; i < PAGE_SIZE + 3; i++)
      await db.query(`insert into forms.submissions (site_id, form_id, form_version, answers) values ('jurislpo','contact',1,'{}'::jsonb)`);
    const p1 = await listSubmissions(db, "ritu", ["jurislpo"], { page: 1 });
    const p2 = await listSubmissions(db, "ritu", ["jurislpo"], { page: 2 });
    expect([p1.rows.length, p2.rows.length, p1.pages]).toEqual([PAGE_SIZE, 5, 2]);
  });

  it("a submission outside the reader's sites is not found; one inside is returned", async () => {
    const [{ id: cv }] = await db.query<{ id: string }>("select id from forms.submissions where site_id='crossventura'");
    const [{ id: jl }] = await db.query<{ id: string }>("select id from forms.submissions where site_id='jurislpo' limit 1");
    expect(await getSubmission(db, "ritu", ["jurislpo"], cv)).toBeNull();
    expect((await getSubmission(db, "ritu", ["jurislpo"], jl))?.site_id).toBe("jurislpo");
    expect(await getSubmission(db, "ritu", ["jurislpo"], "not-a-uuid")).toBeNull();
  });

  it("deleted submissions disappear from the console", async () => {
    await db.query("update forms.submissions set deleted_at = now() where source = 'jotform_import'");
    expect((await listSubmissions(db, "ritu", ["jurislpo"], {})).total).toBe(1);
  });

  it("every list, view and export is written to the audit log, without the search text", async () => {
    const [{ id: jl }] = await db.query<{ id: string }>("select id from forms.submissions where site_id='jurislpo' limit 1");
    await listSubmissions(db, "ritu", ["jurislpo"], { q: "asha@example.com" });
    await getSubmission(db, "ritu", ["jurislpo"], jl);
    await exportCsv(db, "ritu", ["jurislpo"], "jurislpo");
    const a = await audit();
    expect(a.map((x) => x.action)).toEqual(["view", "view", "export"]);
    expect(a.every((x) => x.actor === "ritu")).toBe(true);
    expect(a[2].target).toBe("export:jurislpo:2");
    expect(JSON.stringify(a)).not.toContain("asha@example.com");
  });

  it("export covers only the named site, refuses others, and is formula-safe", async () => {
    await db.query(`insert into forms.submissions (site_id, form_id, form_version, answers) values ('jurislpo','contact',1,'{"full_name":"=cmd|calc"}'::jsonb)`);
    const out = await exportCsv(db, "ritu", ["jurislpo"], "jurislpo");
    expect(out?.count).toBe(3);
    expect(out?.csv).toContain("'=cmd|calc");
    expect(out?.csv).not.toContain("Secret CV Person");
    expect(await exportCsv(db, "ritu", ["jurislpo"], "crossventura")).toBeNull();
    expect((await audit()).filter((x) => x.action === "export")).toHaveLength(1); // the refused one wrote nothing
  });
});
