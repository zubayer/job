import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { serverConfig } from "../config";

/** Service-role client for the worker and internal jobs. Never import from client code. */
export function serviceClient(): SupabaseClient {
  const cfg = serverConfig();
  if (!cfg.supabaseUrl || !cfg.supabaseServiceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL must be set on the server.");
  return createClient(cfg.supabaseUrl, cfg.supabaseServiceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}
