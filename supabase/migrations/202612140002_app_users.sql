create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  display_name text not null,
  role text not null check (role in ('admin', 'kepala_sekolah')),
  password_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.app_sessions (
  token_hash text primary key,
  user_id uuid not null references public.app_users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index if not exists app_users_email_lower_uidx on public.app_users (lower(email));

alter table public.app_users enable row level security;
revoke all on table public.app_users from public, anon, authenticated, service_role;
alter table public.app_sessions enable row level security;
revoke all on table public.app_sessions from public, anon, authenticated, service_role;
