/**
 * Owner bootstrap: grants the owner role to an existing Supabase Auth user.
 *   npm run owner:add -- you@example.com
 * Create the user first (Supabase dashboard → Authentication → Add user, or sign in
 * once with a magic link while signups are temporarily enabled). No default passwords.
 */
import { serviceClient } from "../src/lib/supabase/admin";

for (const f of [".env.local", ".env"]) { try { process.loadEnvFile(f); } catch { /* optional */ } }

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || !email.includes("@")) { console.error("Usage: npm run owner:add -- you@example.com"); process.exit(1); }
  const db = serviceClient();
  let page = 1;
  for (;;) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const user = data.users.find((u) => u.email?.toLowerCase() === email);
    if (user) {
      const { error: e2 } = await db.from("admin_users").upsert({ user_id: user.id, email });
      if (e2) throw e2;
      console.log(`Owner role granted to ${email} (${user.id}).`);
      return;
    }
    if (data.users.length < 200) break;
    page++;
  }
  console.error(`No Supabase Auth user with email ${email}. Create the user first, then re-run.`);
  process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
