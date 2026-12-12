-- Row Level Security. Anonymous visitors and signed-in non-owners can read only
-- published records. Only the owner (public.admin_users) can manage data through
-- the API; the background worker uses the service role on the server only.

alter table public.admin_users enable row level security;
alter table public.organizations enable row level security;
alter table public.jobs enable row level security;
alter table public.job_details enable row level security;
alter table public.sources enable row level security;
alter table public.source_contents enable row level security;
alter table public.field_evidence enable row level security;
alter table public.import_tasks enable row level security;
alter table public.job_revisions enable row level security;
alter table public.source_checks enable row level security;

-- Start from zero and grant explicitly.
revoke all on all tables in schema public from anon, authenticated;

-- Public-readable (rows filtered by RLS)
grant select on public.organizations, public.jobs, public.job_details, public.sources, public.field_evidence
  to anon, authenticated;
-- Management (rows filtered to owner by RLS)
grant insert, update, delete on public.organizations, public.jobs, public.job_details, public.sources, public.field_evidence
  to authenticated;
-- Private tables: no anon access at all; owner-only via RLS.
grant select, insert, update, delete on public.source_contents, public.import_tasks, public.job_revisions, public.source_checks
  to authenticated;
grant select on public.admin_users to authenticated;

grant all on all tables in schema public to service_role;

-- admin_users: a signed-in user may see only their own row; nobody can write via the API.
create policy admin_users_self_read on public.admin_users
  for select to authenticated using (user_id = auth.uid());

-- jobs
create policy jobs_public_read on public.jobs
  for select to anon, authenticated using (publication_state = 'published');
create policy jobs_owner_read on public.jobs
  for select to authenticated using (public.is_owner());
create policy jobs_owner_insert on public.jobs
  for insert to authenticated with check (public.is_owner());
create policy jobs_owner_update on public.jobs
  for update to authenticated using (public.is_owner()) with check (public.is_owner());
create policy jobs_owner_delete on public.jobs
  for delete to authenticated using (public.is_owner());

-- organizations: visible when they have at least one published job
create policy organizations_public_read on public.organizations
  for select to anon, authenticated using (
    exists (select 1 from public.jobs j where j.organization_id = organizations.id and j.publication_state = 'published'));
create policy organizations_owner_all on public.organizations
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- job_details / sources / field_evidence follow their job's publication state
create policy job_details_public_read on public.job_details
  for select to anon, authenticated using (
    exists (select 1 from public.jobs j where j.id = job_details.job_id and j.publication_state = 'published'));
create policy job_details_owner_all on public.job_details
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

create policy sources_public_read on public.sources
  for select to anon, authenticated using (
    exists (select 1 from public.jobs j where j.id = sources.job_id and j.publication_state = 'published'));
create policy sources_owner_all on public.sources
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

create policy field_evidence_public_read on public.field_evidence
  for select to anon, authenticated using (
    exists (select 1 from public.jobs j where j.id = field_evidence.job_id and j.publication_state = 'published'));
create policy field_evidence_owner_all on public.field_evidence
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- Private, owner-only
create policy source_contents_owner_all on public.source_contents
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy import_tasks_owner_all on public.import_tasks
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy job_revisions_owner_all on public.job_revisions
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
create policy source_checks_owner_all on public.source_checks
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
