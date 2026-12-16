-- Teacher mobile accounts are linked to the relational teacher record.
-- The password is still stored only as an Argon2id hash; the application
-- derives the initial password from birth date before hashing it.
alter table public.akun_pengguna
  add column if not exists teacher_id text references public.guru(id) on update cascade on delete set null,
  add column if not exists login_id text,
  add column if not exists birth_fingerprint text,
  add column if not exists must_change_password boolean not null default false,
  add column if not exists last_teacher_sync_at timestamptz;

alter table public.akun_pengguna drop constraint if exists akun_pengguna_teacher_id_fkey;
alter table public.akun_pengguna
  add constraint akun_pengguna_teacher_id_fkey foreign key (teacher_id)
  references public.guru(id) on update cascade on delete cascade;

alter table public.akun_pengguna drop constraint if exists app_users_role_check;
alter table public.akun_pengguna drop constraint if exists akun_pengguna_role_check;
alter table public.akun_pengguna
  add constraint akun_pengguna_role_check check (role in ('admin', 'kepala_sekolah', 'guru'));

alter table public.akun_pengguna drop constraint if exists akun_pengguna_teacher_role_check;
alter table public.akun_pengguna
  add constraint akun_pengguna_teacher_role_check check ((role = 'guru') = (teacher_id is not null));

create unique index if not exists akun_pengguna_teacher_uidx
  on public.akun_pengguna (teacher_id) where teacher_id is not null;
create unique index if not exists akun_pengguna_login_id_uidx
  on public.akun_pengguna (lower(login_id)) where login_id is not null;

alter table public.akun_pengguna enable row level security;
alter table public.sesi_pengguna enable row level security;
revoke all on table public.akun_pengguna, public.sesi_pengguna from public, anon, authenticated, service_role;
