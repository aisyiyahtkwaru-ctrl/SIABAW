begin;
alter table public.akun_pengguna add column if not exists username text;
alter table public.akun_pengguna drop constraint if exists akun_pengguna_username_check;
alter table public.akun_pengguna add constraint akun_pengguna_username_check check (
  username is null or (role in ('admin','kepala_sekolah') and username ~ '^[a-z][a-z0-9._-]{2,31}$')
);
create unique index if not exists akun_pengguna_username_uidx on public.akun_pengguna(lower(username)) where username is not null;
with selected as (
  select distinct on (role) id,case when role='admin' then 'admin' else 'kepalasekolah' end as alias
  from public.akun_pengguna where role in ('admin','kepala_sekolah') and username is null
  order by role,active desc,created_at,id
)
update public.akun_pengguna a set username=s.alias from selected s where a.id=s.id
  and not exists(select 1 from public.akun_pengguna used where lower(used.username)=s.alias);

create table if not exists public.batas_login_nama_pengguna (
  key_hash text primary key,
  attempts integer not null default 0,
  window_started_at timestamptz not null default now()
);
alter table public.batas_login_nama_pengguna enable row level security;
revoke all on public.batas_login_nama_pengguna from public,anon,authenticated;
commit;
