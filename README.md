# JobFeed

A personally curated, publicly readable job news feed. The owner pastes **one job URL** and clicks **Save & Publish**. The platform fetches the official posting, extracts typed facts with per-field evidence, verifies them against the source, enriches the employer profile, and publishes automatically. Anything it can't support goes to a private "needs attention" inbox instead of being guessed.

- **Public:** news-feed layout, full-text search, filters kept in the URL, shareable job pages, local bookmarks (no account), and an "Apply on official website" link.
- **Owner:** single URL box, live import stages (Queued → Fetching → Extracting → Verifying → Enriching → Published / Needs attention), retry, optional field corrections with locks, refresh, hide, archive, delete, evidence and history.
- **Stack:** Next.js 15 (App Router, TypeScript, Tailwind), Supabase (Postgres + Auth + RLS), a durable Postgres queue, and a Node worker.

---

## How an import works

1. **Validate.** Only http(s) URLs on standard ports, with no credentials and no private or internal hosts. Tracking parameters are removed; job-ID parameters are kept.
2. **Deduplicate.** By canonical URL key (unique index), then by employer + requisition ID. A unique index on active tasks blocks races where the same URL is submitted twice.
3. **Fetch the official source.** Public ATS job-board APIs (Greenhouse, Lever, Ashby, Workday) are tried first, then the page itself. The SafeFetcher:
   - validates every DNS answer and binds the socket to the validated address
   - re-validates every redirect and refuses https→http
   - enforces timeouts, size caps and allowed content types
   - respects `robots.txt`
   - never bypasses logins or CAPTCHAs

   If you configure an optional compliant renderer (`RENDERER_URL`), it is used for JavaScript-heavy pages.
4. **Parse.** JSON-LD `JobPosting`, meta tags and the main visible text. Hidden elements are removed. Multi-job pages, careers listing pages and non-job pages are rejected with a clear reason.
5. **Extract.** Precedence is: official structured data → deterministic rules → AI structured output (Zod-validated JSON schema). **An AI value is accepted only if its quoted excerpt actually appears in the fetched text.** Page content is treated as data, never as instructions.
6. **Research missing facts (optional).** Searches for the exact title + employer + job ID. Only pages on the employer's official domain that contain the same title (and job ID) are used. Other results are stored as leads, never as evidence.
7. **Enrich the employer.** Description from the official homepage. Logo only from structured data or icons the official site declares; otherwise a monogram is shown.
8. **Decide and commit.** Auto-publish when the title, employer, official source and a meaningful description are supported. Otherwise the job is kept private in Needs attention. The record, sources and evidence are committed in one transaction (`commit_job_bundle`). Owner-locked fields are never overwritten.
9. **Maintain.** Published jobs are rechecked daily, every 12 h within 7 days of a deadline, and with backoff after failures.
   - 403, 429, 5xx and timeouts → *Temporarily inaccessible*, never *Closed*.
   - *Closed* requires closure wording on the official page, or 404/410 / removal from the ATS on two consecutive checks.
   - If the content changed, a full refresh is queued.

### Data rules built in (and tested)
- Unknown stays unknown ("Not specified" / "Not stated"), never "No". The date a job was added is never shown as its posting date.
- Citizenship, permanent residency, work authorization, sponsorship, OPT/CPT, clearance and export control are separate fields.
- "U.S. citizen **or** permanent resident" is kept as an either/or, not as two separate requirements.
- A "no sponsorship" statement says nothing about OPT/CPT.
- Nothing is inferred from employer type or location.
- "Three references" ≠ "three letters". Letter counts appear only when stated explicitly. Later-stage requests are flagged separately.
- Required and preferred qualifications are kept separate.
- Date-only deadlines show **Due today** all day in the employer's timezone, or the labelled display timezone if none is stated. They become *Past stated deadline* the next day (actual closure unverified).
- Rolling review and open-until-filled are deadline types, not proof that a job is open.

---

## Setup (about 20 minutes)

### 1. Create the Supabase project (free plan is enough)
1. Go to [supabase.com](https://supabase.com) → New project.
2. **SQL Editor** → paste and run `supabase/migrations/20261211000100_schema.sql`, then `supabase/migrations/20261211000200_rls.sql`.
   - Or, with the Supabase CLI: `supabase link` then `supabase db push`.
3. **Authentication → Sign In / Providers → Email:** turn **off** "Allow new users to sign up". There is no open registration.
4. **Authentication → URL Configuration:** set Site URL to your site, and add `https://YOUR-SITE/auth/callback` (plus `http://localhost:3000/auth/callback` for local development) to the Redirect URLs.
5. **Authentication → Users → Add user:** enter your email and a strong password. There is no default password anywhere.

### 2. Configure and run locally
```bash
npm ci
cp .env.example .env.local      # fill in Supabase URL, anon key, service role key, CRON_SECRET
npm run owner:add -- you@example.com   # grants the owner role (server-side table, not user metadata)
npm run dev                     # http://localhost:3000
npm run worker                  # in a second terminal: durable background worker
```
Sign in at `/login` (the person icon in the header), then paste a job URL on `/admin`.

### 3. Optional providers (for full automation)
| Provider | Env vars | Without it |
| --- | --- | --- |
| Anthropic (AI extraction and summaries) | `ANTHROPIC_API_KEY`, `LLM_MODEL` | Structured data + rule-based extraction; summary = opening sentences. The admin page shows a degraded-mode banner. |
| Brave Search API | `BRAVE_SEARCH_API_KEY` | Missing deadlines are not researched. |
| Rendering service | `RENDERER_URL` | JS-only pages without structured data go to Needs attention. |

Cost controls: `LLM_DAILY_BUDGET_USD` (imports fall back to rules when reached), one LLM call per import, `SEARCH_MAX_CALLS_PER_IMPORT`, `IMPORTS_PER_HOUR`. Each import records its duration, tokens, search calls and estimated cost; these appear on the job's admin page.

---

## Deploy

**Web app (Vercel):** import the repo, add every variable from `.env.example` in Project → Settings → Environment Variables, and deploy. `vercel.json` registers two daily scheduled calls (`/api/internal/recheck`, `/api/internal/worker`). Vercel sends `Authorization: Bearer $CRON_SECRET` automatically.

**Processing without a separate server:**
- When you save a URL, the web app starts processing it right after responding (Next.js `after()`).
- The task is already stored in the database. If that run is cut off, the admin page re-triggers processing while a task sits queued, and the daily call reclaims it after its 10-minute lease expires.

**Optional dedicated worker** (faster, recommended for frequent rechecks): run `npm run worker` on any Node host (Railway, Fly.io, Render or a small VM) with the same environment variables.
- `npm run worker:once` drains the queue and exits, so it can be scheduled (for example hourly) with GitHub Actions or system cron.
- Several workers can run at the same time safely (`FOR UPDATE SKIP LOCKED` plus leases).

Note: the Vercel Hobby plan allows daily cron jobs only. Hourly rechecks need the worker, an external scheduler calling `/api/internal/recheck` with the bearer secret, or a paid plan.

---

## Endpoints
| Method | Path | Access |
| --- | --- | --- |
| POST | `/api/admin/imports` `{url}` → 202 `{taskId}` | owner |
| GET | `/api/admin/imports`, `/api/admin/imports/:id` | owner |
| POST | `/api/admin/imports/:id/retry`, `/api/admin/process` | owner |
| POST | `/api/admin/jobs/:id/refresh` (keeps locked fields) | owner |
| PATCH / DELETE | `/api/admin/jobs/:id` (corrections, lock/unlock, publish / hide / archive) | owner |
| GET | `/api/jobs?…filters`, `/api/jobs/:slug` | public (published only) |
| GET/POST | `/api/internal/worker`, `/api/internal/recheck`, `/api/internal/revalidate` | `Bearer CRON_SECRET` |

Mutating owner requests also require a same-origin `Origin` header (CSRF protection).

## Database
Tables: `admin_users`, `organizations`, `jobs`, `job_details`, `sources`, `source_contents` (private raw text), `field_evidence`, `import_tasks`, `job_revisions`, `source_checks`.

RLS:
- Anonymous visitors and signed-in non-owners can **read published rows only**. Private tables are not granted to `anon` at all.
- Only rows in `admin_users` (writable only by the service role / SQL) can manage data.
- Worker functions (`claim_import_tasks`, `commit_job_bundle`) can be executed only by `service_role`.

## Tests
```bash
npm test          # 81 tests
npm run typecheck
npm run build
```
- `tests/core.test.ts`: URL normalization, SSRF ranges (IPv4/IPv6/mapped/NAT64), dates and timezones, due-today, status rules, eligibility alternatives, sponsorship vs OPT/CPT, references vs letters, closure wording, salary, degree, evidence matching, publish rule.
- `tests/pipeline.test.ts`: full pipeline on fictional fixtures — structured JobPosting page, plain HTML, Greenhouse API, multi-job page, careers listing, non-job page, blocked 403, private address, closed posting, prompt-injection page with a malicious AI response (fabricated values are dropped), robots.txt, and the real fetcher refusing private targets.
- `tests/db/rls.test.ts`: runs the real migrations on in-process Postgres (PGlite). Covers anon / non-owner / owner access, privilege escalation, duplicate-task and duplicate-job constraints, queue leases surviving a crashed worker, atomic refresh with revision conflicts, preserved owner overrides, and full-text search.

## Limitations
- PDF-only postings aren't parsed yet (they go to Needs attention with a clear message).
- Sites that require a login, show a bot challenge, disallow crawling in robots.txt, or render only with JavaScript (when no renderer is configured) can't be imported automatically. This is by design.
- Rule-based extraction (no AI key) covers structured fields, eligibility, references, dates, salary, degree, materials and headed sections. Free-form summaries, research topic, role contribution and translations need the AI provider.
- Employer descriptions come from the official homepage meta description, and logos are shown only when officially declared. Sector and mission fields are left empty unless provided.
- `JobPosting` structured-data markup is intentionally **not** emitted. The pages are curated summaries, not the employer's posting.
- Dependency audit: there are moderate advisories in `css-what` (used by cheerio with fixed, non-user selectors) and in the `postcss` copy bundled with Next.js (build time only). Neither handles untrusted input in this app.
- Not yet built (Phase 2): bookmarklet / share target, bulk import, RSS, email digest, PWA, saved-items export.
