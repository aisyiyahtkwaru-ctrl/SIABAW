create table if not exists public.school_data (
  id text primary key check (id = 'tk-aba'),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by text,
  revision bigint not null default 1 check (revision > 0)
);

alter table public.school_data enable row level security;

revoke all on table public.school_data from public, anon, authenticated, service_role;
grant select on table public.school_data to service_role;

create or replace function public.save_school_data(
  p_payload jsonb,
  p_expected_revision bigint default null,
  p_updated_by text default null
)
returns table (payload jsonb, updated_at timestamptz, revision bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  saved public.school_data;
begin
  if jsonb_typeof(p_payload) <> 'object' then
    raise exception using errcode = '22023', message = 'Payload must be a JSON object';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.school_data:tk-aba'));

  select d.revision into current_revision
  from public.school_data as d
  where d.id = 'tk-aba'
  for update;

  if current_revision is not null and p_expected_revision is distinct from current_revision then
    raise exception using errcode = '40001', message = 'School data revision conflict';
  end if;
  if current_revision is null and p_expected_revision is not null then
    raise exception using errcode = '40001', message = 'School data has not been initialized';
  end if;

  insert into public.school_data as d (id, payload, updated_by, revision)
  values ('tk-aba', p_payload, p_updated_by, 1)
  on conflict (id) do update set
    payload = excluded.payload,
    updated_at = now(),
    updated_by = excluded.updated_by,
    revision = d.revision + 1
  returning d.* into saved;

  return query select saved.payload, saved.updated_at, saved.revision;
end;
$$;

revoke all on function public.save_school_data(jsonb, bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.save_school_data(jsonb, bigint, text) to service_role;

notify pgrst, 'reload schema';
