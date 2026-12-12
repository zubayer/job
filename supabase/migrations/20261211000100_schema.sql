-- JobFeed schema. Public tables hold only data that is safe to show once a job is
-- published; raw fetched content, queue state, logs and revisions stay private.

-- gen_random_uuid() is built into Postgres 13+.

-- ---------------------------------------------------------------------------
-- Owner roles (assigned server-side only; never from user metadata)
-- ---------------------------------------------------------------------------
create table public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Organizations
-- ---------------------------------------------------------------------------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  official_domain text,
  website_url text,
  logo_url text,
  logo_source text,
  sector text,
  overview text,
  overview_source_url text,
  mission text,
  enriched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index organizations_domain_key on public.organizations (lower(official_domain)) where official_domain is not null;
create index organizations_name_idx on public.organizations (lower(name));

-- ---------------------------------------------------------------------------
-- Jobs (public identity + summary; filterable typed fields)
-- ---------------------------------------------------------------------------
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  publication_state text not null default 'draft'
    check (publication_state in ('draft', 'published', 'needs_attention', 'hidden', 'archived')),
  revision integer not null default 1,
  locked_fields text[] not null default '{}',

  -- identity
  title text not null,
  job_family text not null default 'other' check (job_family in (
    'postdoc', 'research_scientist', 'research_associate', 'staff_scientist', 'faculty',
    'research_engineer', 'industrial_engineer', 'manufacturing_engineer', 'systems_engineer',
    'data_ai', 'internship', 'other')),
  discipline_tags text[] not null default '{}',
  skills text[] not null default '{}',
  seniority text,
  employment_type text check (employment_type in ('full_time', 'part_time', 'contract', 'temporary', 'internship')),
  work_mode text check (work_mode in ('remote', 'hybrid', 'on_site')),
  organization_id uuid references public.organizations (id) on delete set null,
  organization_name text not null,
  department text,
  lab text,
  hiring_manager text,
  requisition_id text,
  original_url text not null,
  canonical_url text not null,
  canonical_key text not null,
  application_url text,
  language text,

  -- overview
  summary text,
  summary_en text,
  research_topic text,

  -- location
  city text,
  region text,
  country text,
  worksite text,
  remote_geography text,
  location_text text,

  -- timing
  posted_at date,
  posted_precision text check (posted_precision in ('day', 'month', 'datetime')),
  added_at timestamptz not null default now(),
  deadline_at timestamptz,
  deadline_date date,
  deadline_timezone text,
  deadline_tz_assumed boolean not null default false,
  deadline_precision text check (deadline_precision in ('date', 'datetime')),
  deadline_type text not null default 'not_specified'
    check (deadline_type in ('fixed', 'rolling', 'open_until_filled', 'not_specified')),
  deadline_cutoff timestamptz, -- computed instant after which the stated deadline has passed
  review_begins_at date,
  start_date text,
  duration text,

  -- status (base, verified status; display status is derived at render time)
  status text not null default 'unverified'
    check (status in ('open', 'closed', 'unverified', 'inaccessible')),
  status_reason text,
  checked_at timestamptz,
  next_check_at timestamptz,
  consecutive_failures integer not null default 0,
  consecutive_gone integer not null default 0,

  -- eligibility (filterable)
  citizenship text not null default 'not_specified'
    check (citizenship in ('required', 'explicitly_not_required', 'conditional', 'not_specified', 'conflicting')),
  permanent_residency text not null default 'not_specified'
    check (permanent_residency in ('required', 'explicitly_not_required', 'conditional', 'not_specified', 'conflicting')),
  work_authorization text not null default 'not_specified'
    check (work_authorization in ('required', 'explicitly_not_required', 'conditional', 'not_specified', 'conflicting')),
  sponsorship text not null default 'not_specified'
    check (sponsorship in ('available', 'not_available', 'conditional', 'not_specified', 'conflicting')),
  opt_cpt text not null default 'not_specified'
    check (opt_cpt in ('accepted', 'not_accepted', 'conditional', 'not_specified', 'conflicting')),
  clearance text not null default 'not_specified'
    check (clearance in ('required', 'explicitly_not_required', 'conditional', 'not_specified', 'conflicting')),
  export_control text not null default 'not_specified'
    check (export_control in ('required', 'explicitly_not_required', 'conditional', 'not_specified', 'conflicting')),
  eligibility_summary text,

  -- references (null = not specified)
  letters_required boolean,
  letter_count integer check (letter_count between 0 and 20),
  reference_contact_count integer check (reference_contact_count between 0 and 20),

  degree_required text check (degree_required in ('phd', 'masters', 'bachelors', 'associate', 'high_school', 'none')),

  -- compensation
  salary_min numeric,
  salary_max numeric,
  salary_currency text,
  salary_period text check (salary_period in ('hour', 'day', 'week', 'month', 'year')),
  salary_text text,

  search tsvector,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz
);

create unique index jobs_canonical_key on public.jobs (canonical_key);
create unique index jobs_org_requisition_key on public.jobs (organization_id, lower(requisition_id))
  where requisition_id is not null and organization_id is not null;
create index jobs_feed_idx on public.jobs (publication_state, added_at desc);
create index jobs_posted_idx on public.jobs (posted_at desc nulls last);
create index jobs_deadline_idx on public.jobs (deadline_cutoff asc nulls last);
create index jobs_family_idx on public.jobs (job_family);
create index jobs_org_idx on public.jobs (organization_id);
create index jobs_next_check_idx on public.jobs (next_check_at) where publication_state = 'published';
create index jobs_search_idx on public.jobs using gin (search);

create or replace function public.jobs_search_update() returns trigger
language plpgsql set search_path = public as $$
begin
  new.search :=
    setweight(to_tsvector('simple', coalesce(new.title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(new.organization_name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(new.requisition_id, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(new.skills, ' '), '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(new.discipline_tags, ' '), '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(new.location_text, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(new.department, '') || ' ' || coalesce(new.lab, '')), 'C') ||
    setweight(to_tsvector('english', coalesce(new.summary, '') || ' ' || coalesce(new.research_topic, '')), 'D');
  new.updated_at := now();
  return new;
end $$;

create trigger jobs_search_trg before insert or update on public.jobs
  for each row execute function public.jobs_search_update();

-- ---------------------------------------------------------------------------
-- Typed detail fields
-- ---------------------------------------------------------------------------
create table public.job_details (
  job_id uuid primary key references public.jobs (id) on delete cascade,
  responsibilities text[] not null default '{}',
  expected_outcomes text[] not null default '{}',
  research_methods text[] not null default '{}',
  required_qualifications text[] not null default '{}',
  preferred_qualifications text[] not null default '{}',
  required_skills text[] not null default '{}',
  preferred_skills text[] not null default '{}',
  instruments_software text[] not null default '{}',
  certifications text[] not null default '{}',
  field_of_study text,
  experience text,
  publications text,
  materials jsonb not null default '{}'::jsonb, -- {cv, cover_letter, research_statement, writing_sample, transcripts, other[]}
  application_method text,
  public_contact text,
  references_text text,
  reference_later_stage boolean,
  references_optional boolean,
  eligibility_text text,
  eligibility_source_url text,
  benefits text,
  funding_term text,
  role_contribution text,
  role_contribution_inferred boolean not null default false,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Sources and evidence
-- ---------------------------------------------------------------------------
create table public.sources (
  id uuid primary key default gen_random_uuid(),
  job_id uuid references public.jobs (id) on delete cascade,
  organization_id uuid references public.organizations (id) on delete cascade,
  url text not null,
  source_type text not null check (source_type in (
    'official_posting', 'ats_api', 'official_document', 'official_employer', 'secondary', 'aggregator', 'search_snippet')),
  trust_rank integer not null, -- 1 = highest
  title text,
  retrieved_at timestamptz not null default now(),
  http_status integer,
  content_hash text,
  created_at timestamptz not null default now()
);
create index sources_job_idx on public.sources (job_id);

-- Raw fetched text is private (never exposed to anon/authenticated non-owners).
create table public.source_contents (
  source_id uuid primary key references public.sources (id) on delete cascade,
  content_text text not null,
  structured jsonb,
  created_at timestamptz not null default now()
);

create table public.field_evidence (
  id uuid primary key default gen_random_uuid(),
  job_id uuid references public.jobs (id) on delete cascade,
  organization_id uuid references public.organizations (id) on delete cascade,
  field_path text not null,
  source_id uuid references public.sources (id) on delete set null,
  excerpt text check (char_length(excerpt) <= 400),
  structured_value jsonb,
  status text not null check (status in ('verified_official', 'secondary_only', 'inferred', 'not_specified', 'conflicting', 'owner_override', 'derived')),
  derivation text,
  conflict jsonb,
  observed_at timestamptz not null default now(),
  extractor_version text
);
create index field_evidence_job_idx on public.field_evidence (job_id, field_path);

-- ---------------------------------------------------------------------------
-- Import queue, revisions, availability checks (private)
-- ---------------------------------------------------------------------------
create table public.import_tasks (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'import' check (kind in ('import', 'refresh', 'recheck')),
  url text not null,
  normalized_url text not null,
  idempotency_key text not null,
  job_id uuid references public.jobs (id) on delete set null,
  state text not null default 'queued'
    check (state in ('queued', 'running', 'succeeded', 'needs_attention', 'failed', 'dead')),
  stage text not null default 'queued'
    check (stage in ('queued', 'fetching', 'extracting', 'verifying', 'enriching', 'published', 'needs_attention', 'failed', 'done')),
  attempts integer not null default 0,
  max_attempts integer not null default 4,
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  failure_code text,
  failure_message text,
  notes jsonb not null default '[]'::jsonb,   -- degraded-mode notices, warnings, conflicts
  metrics jsonb not null default '{}'::jsonb, -- duration_ms, llm_input_tokens, llm_output_tokens, cost_usd, search_calls
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
-- At most one active task per URL / job: prevents race-condition duplicates.
create unique index import_tasks_active_key on public.import_tasks (idempotency_key)
  where state in ('queued', 'running');
create index import_tasks_claim_idx on public.import_tasks (state, run_after);
create index import_tasks_recent_idx on public.import_tasks (created_at desc);

create table public.job_revisions (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id) on delete cascade,
  actor text not null check (actor in ('owner', 'worker')),
  actor_id uuid,
  event text not null,
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index job_revisions_job_idx on public.job_revisions (job_id, created_at desc);

create table public.source_checks (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id) on delete cascade,
  checked_at timestamptz not null default now(),
  http_status integer,
  outcome text not null check (outcome in ('available', 'closed_evidence', 'gone', 'inaccessible', 'error')),
  evidence text,
  next_check_at timestamptz
);
create index source_checks_job_idx on public.source_checks (job_id, checked_at desc);

-- ---------------------------------------------------------------------------
-- Helper: is the current user the owner?
-- ---------------------------------------------------------------------------
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admin_users where user_id = auth.uid());
$$;
revoke all on function public.is_owner() from public;
grant execute on function public.is_owner() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Queue: claim tasks with SKIP LOCKED; reclaim tasks whose worker died.
-- Only the service role (worker) may call this.
-- ---------------------------------------------------------------------------
create or replace function public.claim_import_tasks(p_worker text, p_limit integer default 1, p_stale_after interval default interval '10 minutes')
returns setof public.import_tasks
language plpgsql security definer set search_path = public as $$
begin
  -- Tasks left 'running' by a crashed worker go back to the queue (or dead-letter).
  update public.import_tasks
     set state = case when attempts >= max_attempts then 'dead' else 'queued' end,
         stage = case when attempts >= max_attempts then 'failed' else 'queued' end,
         failure_code = case when attempts >= max_attempts then 'worker_lost' else failure_code end,
         locked_at = null, locked_by = null, updated_at = now()
   where state = 'running' and locked_at < now() - p_stale_after;

  return query
  update public.import_tasks t
     set state = 'running', stage = 'fetching', locked_at = now(), locked_by = p_worker,
         attempts = t.attempts + 1, updated_at = now()
   where t.id in (
     select id from public.import_tasks
      where state = 'queued' and run_after <= now()
      order by created_at
      for update skip locked
      limit greatest(1, least(p_limit, 25)))
  returning t.*;
end $$;
revoke all on function public.claim_import_tasks(text, integer, interval) from public, anon, authenticated;
grant execute on function public.claim_import_tasks(text, integer, interval) to service_role;

-- ---------------------------------------------------------------------------
-- Atomic commit of an extracted job bundle (worker only).
-- p_job: columns for public.jobs; p_details: columns for job_details;
-- p_sources: [{key, url, source_type, trust_rank, title, http_status, content_hash, content_text, structured}]
-- p_evidence: [{field_path, source_key, excerpt, structured_value, status, derivation, conflict}]
-- p_expected_revision: optimistic lock against concurrent owner edits (null for new jobs).
-- ---------------------------------------------------------------------------
create or replace function public.commit_job_bundle(
  p_job_id uuid,
  p_expected_revision integer,
  p_job jsonb,
  p_details jsonb,
  p_sources jsonb,
  p_evidence jsonb,
  p_extractor_version text,
  p_event text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_job_id;
  v_rev integer;
  v_src jsonb;
  v_src_id uuid;
  v_keys jsonb := '{}'::jsonb;
  v_ev jsonb;
  v_was_published boolean := false;
  v_cur jsonb;
begin
  if v_id is null then
    insert into public.jobs
    select * from jsonb_populate_record(null::public.jobs,
      p_job || jsonb_build_object('id', gen_random_uuid(), 'revision', 1,
        'added_at', now(), 'created_at', now(), 'updated_at', now(),
        'locked_fields', '{}'::text[], 'consecutive_failures', 0, 'consecutive_gone', 0,
        'deadline_type', coalesce(p_job->>'deadline_type', 'not_specified'),
        'deadline_tz_assumed', coalesce((p_job->>'deadline_tz_assumed')::boolean, false),
        'publication_state', coalesce(p_job->>'publication_state', 'draft'),
        'status', coalesce(p_job->>'status', 'unverified'),
        'citizenship', coalesce(p_job->>'citizenship', 'not_specified'),
        'permanent_residency', coalesce(p_job->>'permanent_residency', 'not_specified'),
        'work_authorization', coalesce(p_job->>'work_authorization', 'not_specified'),
        'sponsorship', coalesce(p_job->>'sponsorship', 'not_specified'),
        'opt_cpt', coalesce(p_job->>'opt_cpt', 'not_specified'),
        'clearance', coalesce(p_job->>'clearance', 'not_specified'),
        'export_control', coalesce(p_job->>'export_control', 'not_specified'),
        'job_family', coalesce(p_job->>'job_family', 'other'),
        'discipline_tags', coalesce(p_job->'discipline_tags', '[]'::jsonb),
        'skills', coalesce(p_job->'skills', '[]'::jsonb),
        'published_at', case when p_job->>'publication_state' = 'published' then now() else null end))
    returning id into v_id;
  else
    select revision, publication_state = 'published', to_jsonb(j.*) into v_rev, v_was_published, v_cur
      from public.jobs j where id = v_id for update;
    if v_rev is null then raise exception 'job % not found', v_id using errcode = 'P0002'; end if;
    if p_expected_revision is not null and v_rev <> p_expected_revision then
      raise exception 'revision conflict on job %', v_id using errcode = '40001';
    end if;
    update public.jobs j set
      (title, job_family, discipline_tags, skills, seniority, employment_type, work_mode, organization_id,
       organization_name, department, lab, hiring_manager, requisition_id, canonical_url, application_url, language,
       summary, summary_en, research_topic, city, region, country, worksite, remote_geography, location_text,
       posted_at, posted_precision, deadline_at, deadline_date, deadline_timezone, deadline_tz_assumed,
       deadline_precision, deadline_type, deadline_cutoff, review_begins_at, start_date, duration,
       status, status_reason, checked_at, next_check_at, consecutive_failures, consecutive_gone,
       citizenship, permanent_residency, work_authorization, sponsorship, opt_cpt, clearance, export_control,
       eligibility_summary, letters_required, letter_count, reference_contact_count, degree_required,
       salary_min, salary_max, salary_currency, salary_period, salary_text, publication_state)
      = (r.title, r.job_family, r.discipline_tags, r.skills, r.seniority, r.employment_type, r.work_mode, r.organization_id,
       r.organization_name, r.department, r.lab, r.hiring_manager, r.requisition_id, r.canonical_url, r.application_url, r.language,
       r.summary, r.summary_en, r.research_topic, r.city, r.region, r.country, r.worksite, r.remote_geography, r.location_text,
       r.posted_at, r.posted_precision, r.deadline_at, r.deadline_date, r.deadline_timezone, r.deadline_tz_assumed,
       r.deadline_precision, r.deadline_type, r.deadline_cutoff, r.review_begins_at, r.start_date, r.duration,
       r.status, r.status_reason, r.checked_at, r.next_check_at, r.consecutive_failures, r.consecutive_gone,
       r.citizenship, r.permanent_residency, r.work_authorization, r.sponsorship, r.opt_cpt, r.clearance, r.export_control,
       r.eligibility_summary, r.letters_required, r.letter_count, r.reference_contact_count, r.degree_required,
       r.salary_min, r.salary_max, r.salary_currency, r.salary_period, r.salary_text, r.publication_state)
    from jsonb_populate_record(null::public.jobs, v_cur || p_job) r
    where j.id = v_id;
    update public.jobs set revision = revision + 1,
      published_at = case when publication_state = 'published' and published_at is null then now() else published_at end
     where id = v_id;
  end if;

  if p_details is not null then
    insert into public.job_details (job_id) values (v_id) on conflict (job_id) do nothing;
    select to_jsonb(d.*) into v_cur from public.job_details d where d.job_id = v_id;
    update public.job_details d set
      (responsibilities, expected_outcomes, research_methods, required_qualifications, preferred_qualifications,
       required_skills, preferred_skills, instruments_software, certifications, field_of_study, experience,
       publications, materials, application_method, public_contact, references_text, reference_later_stage,
       references_optional, eligibility_text, eligibility_source_url, benefits, funding_term,
       role_contribution, role_contribution_inferred, updated_at)
      = (r.responsibilities, r.expected_outcomes, r.research_methods, r.required_qualifications, r.preferred_qualifications,
       r.required_skills, r.preferred_skills, r.instruments_software, r.certifications, r.field_of_study, r.experience,
       r.publications, r.materials, r.application_method, r.public_contact, r.references_text, r.reference_later_stage,
       r.references_optional, r.eligibility_text, r.eligibility_source_url, r.benefits, r.funding_term,
       r.role_contribution, r.role_contribution_inferred, now())
    from jsonb_populate_record(null::public.job_details, v_cur || p_details) r
    where d.job_id = v_id;
  end if;

  -- Sources: new evidence replaces the previous extraction's evidence (owner overrides are kept).
  if p_sources is not null then
    delete from public.field_evidence where job_id = v_id and status <> 'owner_override';
    for v_src in select * from jsonb_array_elements(p_sources) loop
      insert into public.sources (job_id, url, source_type, trust_rank, title, http_status, content_hash, retrieved_at)
      values (v_id, v_src->>'url', v_src->>'source_type', (v_src->>'trust_rank')::int, v_src->>'title',
              nullif(v_src->>'http_status', '')::int, v_src->>'content_hash', coalesce((v_src->>'retrieved_at')::timestamptz, now()))
      returning id into v_src_id;
      if v_src ? 'content_text' and v_src->>'content_text' is not null then
        insert into public.source_contents (source_id, content_text, structured)
        values (v_src_id, v_src->>'content_text', v_src->'structured');
      end if;
      v_keys := v_keys || jsonb_build_object(v_src->>'key', v_src_id);
    end loop;
  end if;

  if p_evidence is not null then
    for v_ev in select * from jsonb_array_elements(p_evidence) loop
      insert into public.field_evidence (job_id, field_path, source_id, excerpt, structured_value, status, derivation, conflict, extractor_version)
      values (v_id, v_ev->>'field_path', nullif(v_keys->>(v_ev->>'source_key'), '')::uuid,
              left(v_ev->>'excerpt', 400), v_ev->'structured_value', v_ev->>'status', v_ev->>'derivation',
              v_ev->'conflict', p_extractor_version);
    end loop;
  end if;

  insert into public.job_revisions (job_id, actor, event, changes)
  values (v_id, 'worker', p_event, jsonb_build_object('extractor_version', p_extractor_version,
          'publication_state', p_job->>'publication_state', 'was_published', v_was_published));
  return v_id;
end $$;
revoke all on function public.commit_job_bundle(uuid, integer, jsonb, jsonb, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.commit_job_bundle(uuid, integer, jsonb, jsonb, jsonb, jsonb, text, text) to service_role;
