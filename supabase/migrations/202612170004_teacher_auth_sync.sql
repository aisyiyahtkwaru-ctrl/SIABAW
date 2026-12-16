begin;
alter table public.akun_pengguna
  add column if not exists auth_login_id text,
  add column if not exists auth_birth_fingerprint text,
  add column if not exists auth_synced_at timestamptz;

create table if not exists public.antrean_sinkronisasi_auth_guru (
  teacher_id text primary key,
  auth_user_id uuid,
  state text not null default 'pending' check(state in ('pending','synced','incomplete','error')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  updated_at timestamptz not null default now()
);
alter table public.antrean_sinkronisasi_auth_guru enable row level security;
revoke all on public.antrean_sinkronisasi_auth_guru from public,anon,authenticated;

-- Bootstrap already-linked identities without resetting existing passwords.
update public.akun_pengguna a set auth_login_id=a.login_id,
  auth_birth_fingerprint=a.birth_fingerprint,auth_synced_at=now()
where a.role='guru' and a.supabase_user_id is not null and a.auth_synced_at is null
  and a.active and a.birth_fingerprint is not null and exists(
    select 1 from auth.users u where u.id=a.supabase_user_id
    and lower(u.email)=lower(a.email) and u.email_confirmed_at is not null
  );

create or replace function public.queue_teacher_auth_sync()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_id text; v_auth uuid;
begin
  if tg_op='UPDATE' then
    if (old.name,old.contact,old.status,old.archived,old.legacy_fields->>'birth')
      is not distinct from (new.name,new.contact,new.status,new.archived,new.legacy_fields->>'birth') then return new; end if;
  end if;
  if tg_op='DELETE' then v_id:=old.id; else v_id:=new.id; end if;
  select a.supabase_user_id into v_auth from public.akun_pengguna a where a.teacher_id=v_id and a.role='guru';
  insert into public.antrean_sinkronisasi_auth_guru(teacher_id,auth_user_id)
  values(v_id,v_auth) on conflict(teacher_id) do update set
    auth_user_id=coalesce(excluded.auth_user_id,public.antrean_sinkronisasi_auth_guru.auth_user_id),
    state='pending',attempts=0,next_attempt_at=now(),last_error=null,updated_at=now();
  -- Block the old login immediately when identity/status changes. The worker
  -- reactivates it only after Auth and the teacher record agree.
  if tg_op='UPDATE' then
    if (old.contact,old.status,old.archived,old.legacy_fields->>'birth')
      is distinct from (new.contact,new.status,new.archived,new.legacy_fields->>'birth') then
      update public.akun_pengguna set active=false,updated_at=now() where teacher_id=v_id and role='guru';
      delete from public.sesi_pengguna where user_id in(select id from public.akun_pengguna where teacher_id=v_id and role='guru');
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.queue_teacher_auth_sync() from public,anon,authenticated;
drop trigger if exists queue_teacher_auth_sync on public.guru;
create trigger queue_teacher_auth_sync before insert or update or delete on public.guru
for each row execute function public.queue_teacher_auth_sync();

insert into public.antrean_sinkronisasi_auth_guru(teacher_id,auth_user_id)
select g.id,a.supabase_user_id from public.guru g left join public.akun_pengguna a on a.teacher_id=g.id and a.role='guru'
on conflict(teacher_id) do nothing;

create or replace function public.teacher_account_sync_status_data()
returns jsonb language sql stable security definer set search_path='' as $$
  with teachers as (
    select g.id,g.name,
      case when q.state='error' then 'error'
        when coalesce(g.contact,'')='' or coalesce(g.legacy_fields->>'birth','')='' or q.state='incomplete' then 'incomplete'
        when coalesce(q.state,'pending')='pending' then 'pending'
        when a.active and a.supabase_user_id is not null and a.auth_login_id=a.login_id
          and a.auth_birth_fingerprint=a.birth_fingerprint
          and lower(u.email)=lower(a.email) and u.email_confirmed_at is not null
          and (u.banned_until is null or u.banned_until<now()) then 'synced'
        else 'pending' end as sync_state,
      q.last_error,q.updated_at as synced_at,
      array_remove(array[
        case when coalesce(g.contact,'')='' then 'WhatsApp' end,
        case when coalesce(g.legacy_fields->>'birth','')='' then 'tanggal lahir' end
      ],null) as missing
    from public.guru g left join public.akun_pengguna a on a.teacher_id=g.id and a.role='guru'
    left join public.antrean_sinkronisasi_auth_guru q on q.teacher_id=g.id
    left join auth.users u on u.id=a.supabase_user_id
    where g.status='Aktif' and not g.archived
  ), items as (
    select jsonb_build_object('id',id,'name',name,'ready',sync_state='synced','syncState',sync_state,
      'missing',missing,'message',last_error,'syncedAt',synced_at) as value,sync_state from teachers order by lower(name)
  ) select jsonb_build_object(
    'teachers',coalesce(jsonb_agg(value),'[]'::jsonb),
    'ready',count(*) filter(where sync_state='synced'),
    'pending',count(*) filter(where sync_state='pending'),
    'errors',count(*) filter(where sync_state='error'),
    'incomplete',count(*) filter(where sync_state='incomplete'),
    'missing',coalesce(jsonb_agg(value) filter(where sync_state<>'synced'),'[]'::jsonb)
  ) from items
$$;
revoke all on function public.teacher_account_sync_status_data() from public,anon,authenticated;
create or replace function public.client_teacher_account_sync_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if coalesce(public.current_tk_aba_role(),'') not in ('admin','kepala_sekolah') then
    raise exception using errcode='42501',message='Akses admin diperlukan';
  end if;
  return public.teacher_account_sync_status_data();
end $$;
revoke all on function public.client_teacher_account_sync_status() from public,anon;
grant execute on function public.client_teacher_account_sync_status() to authenticated;
commit;
