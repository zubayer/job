// Runs the real migration files on an in-process Postgres (PGlite) with a minimal
// stand-in for Supabase's auth schema and roles, so RLS can be tested without Docker.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export const OWNER = "00000000-0000-0000-0000-0000000000a1";
export const STRANGER = "00000000-0000-0000-0000-0000000000b2";

export async function createDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
  `);
  const dir = path.resolve(__dirname, "../../supabase/migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(path.join(dir, f), "utf8"));
  }
  await db.exec(`
    insert into auth.users values ('${OWNER}', 'owner@example.com'), ('${STRANGER}', 'someone@example.com');
    insert into public.admin_users (user_id, email) values ('${OWNER}', 'owner@example.com');
  `);
  return db;
}

/** Run statements as a given role/user inside a transaction (like PostgREST does). */
export async function as<T = any>(db: PGlite, role: "anon" | "authenticated" | "service_role", sub: string | null, sql: string, params: unknown[] = []) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub ?? ""]);
    const res = await db.query<T>(sql, params);
    await db.exec("commit");
    return res;
  } catch (e) {
    await db.exec("rollback");
    throw e;
  }
}
