begin;

create table if not exists public.antrean_pembersihan_foto_guru (
  object_path text primary key check (object_path ~ '^[A-Za-z0-9_-]+/[a-f0-9]{64}\.(jpeg|png|webp)$'),
  not_before timestamptz not null default (now() + interval '24 hours'),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);
alter table public.antrean_pembersihan_foto_guru enable row level security;
revoke all on public.antrean_pembersihan_foto_guru from public, anon, authenticated;

create or replace function public.queue_retired_teacher_photo()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_photo text := old.legacy_fields->>'photo';
begin
  if tg_op = 'UPDATE' and old_photo is not distinct from new.legacy_fields->>'photo' then return new; end if;
  if old_photo ~ '^/api/teacher-photos/[A-Za-z0-9_-]+/[a-f0-9]{64}\.(jpeg|png|webp)$' then
    insert into public.antrean_pembersihan_foto_guru(object_path, not_before)
    values (substr(old_photo, length('/api/teacher-photos/') + 1), now() + interval '1 minute')
    on conflict(object_path) do update set
      not_before = greatest(public.antrean_pembersihan_foto_guru.not_before, excluded.not_before);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.queue_retired_teacher_photo() from public, anon, authenticated;
drop trigger if exists queue_retired_teacher_photo on public.guru;
create trigger queue_retired_teacher_photo after update of legacy_fields or delete on public.guru
for each row execute function public.queue_retired_teacher_photo();

commit;
