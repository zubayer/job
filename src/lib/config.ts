/**
 * Server-side configuration. Secrets are read only on the server; nothing here is
 * imported by client components. Missing optional providers put the pipeline into
 * a clearly reported degraded mode instead of failing or faking data.
 */
const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

export function serverConfig() {
  const env = process.env;
  return {
    siteUrl: (env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, ""),
    siteName: env.NEXT_PUBLIC_SITE_NAME ?? "JobFeed",
    displayTz: env.DISPLAY_TIMEZONE ?? "America/Chicago",
    supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    supabaseAnonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
    supabaseServiceKey: env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    cronSecret: env.CRON_SECRET ?? "",
    llm: {
      provider: env.LLM_PROVIDER ?? (env.ANTHROPIC_API_KEY ? "anthropic" : "none"),
      apiKey: env.ANTHROPIC_API_KEY ?? "",
      model: env.LLM_MODEL ?? "claude-haiku-5-5",
      maxInputChars: num(env.LLM_MAX_INPUT_CHARS, 60000),
      maxCallsPerImport: num(env.LLM_MAX_CALLS_PER_IMPORT, 1),
      dailyBudgetUsd: num(env.LLM_DAILY_BUDGET_USD, 2),
      inputCostPerMTok: num(env.LLM_INPUT_COST_PER_MTOK, 1),
      outputCostPerMTok: num(env.LLM_OUTPUT_COST_PER_MTOK, 5),
    },
    search: {
      provider: env.SEARCH_PROVIDER ?? (env.BRAVE_SEARCH_API_KEY ? "brave" : "none"),
      apiKey: env.BRAVE_SEARCH_API_KEY ?? "",
      maxCallsPerImport: num(env.SEARCH_MAX_CALLS_PER_IMPORT, 2),
      dailyLimit: num(env.SEARCH_DAILY_LIMIT, 100),
    },
    renderer: {
      // Optional compliant rendering service for JS-heavy pages (must enforce its own egress policy).
      url: env.RENDERER_URL ?? "",
      token: env.RENDERER_TOKEN ?? "",
    },
    fetch: {
      timeoutMs: num(env.FETCH_TIMEOUT_MS, 15000),
      maxBytes: num(env.FETCH_MAX_BYTES, 3_000_000),
      userAgent: env.FETCH_USER_AGENT ?? `JobFeedBot/1.0 (+${(env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "")}/about)`,
      respectRobots: env.FETCH_RESPECT_ROBOTS !== "false",
    },
    limits: {
      importsPerHour: num(env.IMPORTS_PER_HOUR, 60),
      recheckBatch: num(env.RECHECK_BATCH, 40),
      workerConcurrency: num(env.WORKER_CONCURRENCY, 2),
      workerPollMs: num(env.WORKER_POLL_MS, 3000),
      perDomainDelayMs: num(env.PER_DOMAIN_DELAY_MS, 2000),
    },
  };
}

export type ServerConfig = ReturnType<typeof serverConfig>;

export const EXTRACTOR_VERSION = "jobfeed-extract/1.0";
