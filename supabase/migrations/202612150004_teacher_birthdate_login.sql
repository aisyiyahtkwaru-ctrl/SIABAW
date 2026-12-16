-- Teachers keep using their WhatsApp number and birth date (YYYYMMDD) to sign in.
-- No forced first-login password change.

update public.akun_pengguna
set must_change_password=false, updated_at=now()
where role='guru' and must_change_password;

create or replace function public.current_tk_aba_teacher_id()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.teacher_id
  from public.akun_pengguna a
  where a.supabase_user_id=auth.uid() and a.active and a.role='guru'
  limit 1
$$;

create or replace function public.client_link_current_teacher()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user auth.users%rowtype;
  v_account public.akun_pengguna%rowtype;
begin
  select * into v_user from auth.users where id=auth.uid();
  if v_user.id is null or v_user.email is null or v_user.email_confirmed_at is null then
    raise exception using errcode='42501', message='Akun Supabase Auth dengan email terverifikasi diperlukan';
  end if;
  select * into v_account from public.akun_pengguna
    where role='guru' and active and lower(email)=lower(v_user.email)
      and (supabase_user_id is null or supabase_user_id=v_user.id)
    for update;
  if v_account.id is null then
    raise exception using errcode='42501', message='Login Auth tidak cocok dengan akun guru aktif';
  end if;
  update public.akun_pengguna
  set supabase_user_id=v_user.id, must_change_password=false, updated_at=now()
  where id=v_account.id and (supabase_user_id is null or must_change_password);
  return jsonb_build_object('id',v_account.id,'name',v_account.display_name,'role',v_account.role,'teacherId',v_account.teacher_id,'mustChangePassword',false);
end;
$$;

create or replace function public.client_teacher_profile()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id',a.id,'name',a.display_name,'role',a.role,'teacherId',a.teacher_id,'mustChangePassword',false)
  from public.akun_pengguna a
  where a.supabase_user_id=auth.uid() and a.active and a.role='guru'
$$;

drop trigger if exists track_tk_aba_teacher_password_change on auth.users;
drop function if exists public.track_tk_aba_teacher_password_change();

create or replace function public.client_teacher_password_change_required()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select false
  where exists(select 1 from public.akun_pengguna a where a.supabase_user_id=auth.uid() and a.active and a.role='guru')
$$;
