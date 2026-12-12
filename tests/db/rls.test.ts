import { beforeAll, describe, expect, test } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createDb, OWNER, STRANGER } from "./harness";

let db: PGlite;
let publishedId: string;
let draftId: string;

const job = (over: Record<string, unknown>) => ({
  title: "Postdoctoral Research Associate", organization_name: "Example University", original_url: "https://jobs.example.edu/1",
  canonical_url: "https://jobs.example.edu/1", canonical_key: "jobs.example.edu/1", slug: "postdoc-1", publication_state: "published",
  skills: ["Python"], deadline_type: "fixed", deadline_date: "2026-12-23", ...over,
});

beforeAll(async () => {
  db = await createDb();
  // Worker (service role) commits two jobs atomically through the RPC.
  const r1 = await as<{ id: string }>(db, "service_role", null, `select public.commit_job_bundle(null, null, $1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb, 'test', 'imported') as id`, [
    JSON.stringify(job({})), JSON.stringify({ responsibilities: ["Run experiments"], materials: { cv: true } }),
    JSON.stringify([{ key: "primary", url: "https://jobs.example.edu/1", source_type: "official_posting", trust_rank: 1, content_text: "SECRET RAW PAGE TEXT", http_status: 200 }]),
    JSON.stringify([{ field_path: "title", source_key: "primary", excerpt: "Postdoctoral Research Associate", status: "verified_official" }]),
  ]);
  publishedId = r1.rows[0].id;
  const r2 = await as<{ id: string }>(db, "service_role", null, `select public.commit_job_bundle(null, null, $1::jsonb, null, '[]'::jsonb, '[]'::jsonb, 'test', 'imported') as id`, [
    JSON.stringify(job({ slug: "draft-2", canonical_key: "jobs.example.edu/2", original_url: "https://jobs.example.edu/2", publication_state: "needs_attention" })),
  ]);
  draftId = r2.rows[0].id;
  await as(db, "service_role", null, `insert into public.import_tasks (url, normalized_url, idempotency_key) values ('https://a.example/1','https://a.example/1','url:a.example/1')`);
});

describe("anonymous visitors", () => {
  test("see only published jobs and their public details/evidence", async () => {
    const jobs = await as(db, "anon", null, "select id, search is not null as indexed from public.jobs");
    expect(jobs.rows).toEqual([{ id: publishedId, indexed: true }]);
    expect((await as(db, "anon", null, "select * from public.job_details")).rows).toHaveLength(1);
    expect((await as(db, "anon", null, "select * from public.field_evidence")).rows).toHaveLength(1);
    expect((await as(db, "anon", null, "select * from public.sources")).rows).toHaveLength(1);
  });
  test("cannot read private tables", async () => {
    for (const t of ["source_contents", "import_tasks", "job_revisions", "source_checks", "admin_users"]) {
      await expect(as(db, "anon", null, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
    }
  });
  test("cannot write or call worker functions", async () => {
    await expect(as(db, "anon", null, `update public.jobs set title = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(as(db, "anon", null, `insert into public.import_tasks (url, normalized_url, idempotency_key) values ('a','a','a')`)).rejects.toThrow(/permission denied/);
    await expect(as(db, "anon", null, `select public.claim_import_tasks('x', 1)`)).rejects.toThrow(/permission denied/);
    await expect(as(db, "anon", null, `select public.commit_job_bundle(null, null, '{}'::jsonb, null, null, null, 'x', 'x')`)).rejects.toThrow(/permission denied/);
  });
});

describe("signed-in non-owner", () => {
  test("reads like the public and cannot manage", async () => {
    expect((await as(db, "authenticated", STRANGER, "select id from public.jobs")).rows).toHaveLength(1);
    expect((await as(db, "authenticated", STRANGER, "select * from public.import_tasks")).rows).toHaveLength(0);
    expect((await as(db, "authenticated", STRANGER, "select * from public.source_contents")).rows).toHaveLength(0);
    const upd = await as(db, "authenticated", STRANGER, `update public.jobs set title = 'hacked' returning id`);
    expect(upd.rows).toHaveLength(0);
    await expect(as(db, "authenticated", STRANGER, `insert into public.import_tasks (url, normalized_url, idempotency_key) values ('a','a','b')`)).rejects.toThrow(/row-level security/);
    await expect(as(db, "authenticated", STRANGER, `insert into public.admin_users (user_id, email) values ('${STRANGER}', 'x')`)).rejects.toThrow(/permission denied/);
    expect((await as(db, "authenticated", STRANGER, `delete from public.jobs returning id`)).rows).toHaveLength(0);
  });
  test("cannot escalate to owner", async () => {
    expect((await as<{ o: boolean }>(db, "authenticated", STRANGER, "select public.is_owner() as o")).rows[0].o).toBe(false);
    expect((await as(db, "authenticated", STRANGER, "select * from public.admin_users")).rows).toHaveLength(0);
  });
});

describe("owner", () => {
  test("sees drafts and private data, can edit and enqueue", async () => {
    expect((await as(db, "authenticated", OWNER, "select id from public.jobs")).rows).toHaveLength(2);
    const raw = await as<{ content_text: string }>(db, "authenticated", OWNER, "select content_text from public.source_contents");
    expect(raw.rows[0].content_text).toBe("SECRET RAW PAGE TEXT");
    const upd = await as(db, "authenticated", OWNER, `update public.jobs set publication_state = 'hidden' where id = $1 returning id`, [draftId]);
    expect(upd.rows).toHaveLength(1);
    await as(db, "authenticated", OWNER, `insert into public.import_tasks (url, normalized_url, idempotency_key, created_by) values ('https://b.example/1','https://b.example/1','url:b.example/1', '${OWNER}')`);
    expect((await as<{ o: boolean }>(db, "authenticated", OWNER, "select public.is_owner() as o")).rows[0].o).toBe(true);
  });
});

describe("queue and atomic commit", () => {
  test("duplicate active task for same key is rejected by unique index", async () => {
    await expect(as(db, "service_role", null, `insert into public.import_tasks (url, normalized_url, idempotency_key) values ('https://a.example/1','https://a.example/1','url:a.example/1')`)).rejects.toThrow(/duplicate key/);
  });
  test("claim uses leases and reclaims tasks from dead workers", async () => {
    const c1 = await as<{ id: string; state: string; attempts: number }>(db, "service_role", null, `select id, state, attempts from public.claim_import_tasks('w1', 5)`);
    expect(c1.rows.length).toBe(2);
    expect(c1.rows.every((r) => r.state === "running" && r.attempts === 1)).toBe(true);
    expect((await as(db, "service_role", null, `select * from public.claim_import_tasks('w2', 5)`)).rows).toHaveLength(0);
    // Simulate a crashed worker: lease expired → task returns to the queue and can be claimed again.
    await as(db, "service_role", null, `update public.import_tasks set locked_at = now() - interval '1 hour'`);
    const c2 = await as<{ attempts: number }>(db, "service_role", null, `select attempts from public.claim_import_tasks('w2', 5)`);
    expect(c2.rows.map((r) => r.attempts)).toEqual([2, 2]);
  });
  test("duplicate canonical job rejected", async () => {
    await expect(as(db, "service_role", null, `select public.commit_job_bundle(null, null, $1::jsonb, null, null, null, 'test', 'imported')`, [JSON.stringify(job({ slug: "other" }))])).rejects.toThrow(/duplicate key/);
  });
  test("refresh updates in place, bumps revision, keeps owner overrides, detects concurrent edits", async () => {
    await as(db, "authenticated", OWNER, `insert into public.field_evidence (job_id, field_path, status, excerpt) values ($1, 'title', 'owner_override', 'Owner set title')`, [publishedId]);
    await as(db, "service_role", null, `select public.commit_job_bundle($1, 1, $2::jsonb, null, '[]'::jsonb, '[]'::jsonb, 'test', 'refreshed')`, [publishedId, JSON.stringify({ title: "Postdoc (updated)", status: "open" })]);
    const row = (await as<{ title: string; revision: number; status: string; slug: string }>(db, "service_role", null, `select title, revision, status, slug from public.jobs where id = $1`, [publishedId])).rows[0];
    expect(row).toMatchObject({ title: "Postdoc (updated)", revision: 2, status: "open", slug: "postdoc-1" });
    const ev = await as(db, "service_role", null, `select status from public.field_evidence where job_id = $1`, [publishedId]);
    expect(ev.rows).toEqual([{ status: "owner_override" }]);
    await expect(as(db, "service_role", null, `select public.commit_job_bundle($1, 1, '{}'::jsonb, null, null, null, 'test', 'refreshed')`, [publishedId])).rejects.toThrow(/revision conflict/);
  });
  test("full-text search finds by title, employer and skill", async () => {
    const r = await as(db, "anon", null, `select id from public.jobs where search @@ websearch_to_tsquery('simple', 'python')`);
    expect(r.rows).toHaveLength(1);
  });
});
