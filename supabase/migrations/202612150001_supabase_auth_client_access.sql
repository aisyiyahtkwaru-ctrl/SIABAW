-- Permit direct Supabase Auth clients through narrowly scoped RPCs.
-- No table grants are added; relational tables remain private behind RLS.

alter table public.akun_pengguna
  add column if not exists supabase_user_id uuid unique references auth.users(id) on delete set null;

create or replace function public.current_tk_aba_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.role
  from public.akun_pengguna a
  where a.supabase_user_id = auth.uid()
    and a.active
  limit 1
$$;

create or replace function public.current_tk_aba_teacher_id()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.teacher_id
  from public.akun_pengguna a
  where a.supabase_user_id = auth.uid()
    and a.active
    and a.role = 'guru'
    and not a.must_change_password
  limit 1
$$;

revoke all on function public.current_tk_aba_role() from public, anon;
revoke all on function public.current_tk_aba_teacher_id() from public, anon;
grant execute on function public.current_tk_aba_role() to authenticated;
grant execute on function public.current_tk_aba_teacher_id() to authenticated;

create or replace function public.client_admin_school_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(public.current_tk_aba_role(), '') not in ('admin', 'kepala_sekolah') then
    raise exception using errcode = '42501', message = 'Akses admin diperlukan';
  end if;
  return jsonb_build_object(
    'payload', public.export_relational_school_data(),
    'revision', (select b.revision from public.cadangan_data_sekolah b where b.id='tk-aba'),
    'updatedAt', (select b.updated_at from public.cadangan_data_sekolah b where b.id='tk-aba'),
    'serverNow', clock_timestamp(),
    'schoolDate', to_char(clock_timestamp() at time zone 'Asia/Jakarta', 'YYYY-MM-DD')
  );
end;
$$;

create or replace function public.client_link_current_admin()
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
    raise exception using errcode='42501', message='Akun Supabase Auth dengan email diperlukan';
  end if;
  select * into v_account
  from public.akun_pengguna
  where lower(email)=lower(v_user.email)
    and active and role in ('admin','kepala_sekolah')
    and (supabase_user_id is null or supabase_user_id=v_user.id)
  for update;
  if v_account.id is null then
    raise exception using errcode='42501', message='Email Auth terverifikasi tidak cocok dengan akun Admin/Kepala Sekolah aktif';
  end if;
  if v_user.email_confirmed_at is null then
    raise exception using errcode='42501', message='Verifikasi email Supabase Auth dahulu';
  end if;
  update public.akun_pengguna set supabase_user_id=v_user.id,updated_at=now() where id=v_account.id and supabase_user_id is null;
  return jsonb_build_object('id',v_account.id,'email',v_account.email,'name',v_account.display_name,'role',v_account.role);
end;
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
    where role='guru' and active
      and lower(email)=lower(v_user.email)
      and (supabase_user_id is null or supabase_user_id=v_user.id)
    for update;
  if v_account.id is null then
    raise exception using errcode='42501', message='Login Auth tidak cocok dengan akun guru aktif';
  end if;
  update public.akun_pengguna set supabase_user_id=v_user.id,updated_at=now() where id=v_account.id and supabase_user_id is null;
  return jsonb_build_object('id',v_account.id,'name',v_account.display_name,'role',v_account.role,'teacherId',v_account.teacher_id,'mustChangePassword',v_account.must_change_password);
end;
$$;

create or replace function public.client_teacher_profile()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id',a.id,'name',a.display_name,'role',a.role,'teacherId',a.teacher_id,'mustChangePassword',a.must_change_password)
  from public.akun_pengguna a
  where a.supabase_user_id=auth.uid() and a.active and a.role='guru'
$$;

create or replace function public.track_tk_aba_teacher_password_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    update public.akun_pengguna
    set must_change_password=false, updated_at=now()
    where supabase_user_id=new.id and role='guru' and active;
  end if;
  return new;
end;
$$;

drop trigger if exists track_tk_aba_teacher_password_change on auth.users;
create trigger track_tk_aba_teacher_password_change
after update of encrypted_password on auth.users
for each row execute function public.track_tk_aba_teacher_password_change();

create or replace function public.client_teacher_password_change_required()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select a.must_change_password
  from public.akun_pengguna a
  where a.supabase_user_id=auth.uid() and a.active and a.role='guru'
$$;

create or replace function public.client_school_clock()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'serverNow', clock_timestamp(),
    'schoolDate', to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD'),
    'time', to_char(clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI:SS'),
    'timezone', 'Asia/Jakarta'
  )
  where auth.uid() is not null and public.current_tk_aba_role() is not null
$$;

create or replace function public.client_teacher_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_teacher_id text := public.current_tk_aba_teacher_id();
  v_payload jsonb;
  v_result jsonb;
  v_day record;
  v_rows jsonb;
  v_teacher jsonb;
  v_safe_teacher jsonb;
  v_key text;
  v_section text;
  v_value jsonb;
  v_safe_value jsonb;
  v_units jsonb;
begin
  if v_teacher_id is null then
    raise exception using errcode = '42501', message = 'Akses guru diperlukan';
  end if;
  v_payload := public.export_relational_school_data();
  select person into v_teacher
  from jsonb_array_elements(v_payload->'people') as people(person)
  where person->>'id' = v_teacher_id;
  if v_teacher is null then
    raise exception using errcode = 'P0002', message = 'Profil guru tidak ditemukan';
  end if;
  v_safe_teacher := jsonb_strip_nulls(jsonb_build_object(
    'id', v_teacher->'id', 'nama', v_teacher->'nama', 'jabatan', v_teacher->'jabatan',
    'status', v_teacher->'status', 'units', v_teacher->'units',
    'pokok', v_teacher->'pokok', 'tunjangan', v_teacher->'tunjangan',
    'components', v_teacher->'components', 'allocation', v_teacher->'allocation',
    'allocationConfirmed', v_teacher->'allocationConfirmed',
    'salaryBaseline', v_teacher->'salaryBaseline', 'salaryTimeline', v_teacher->'salaryTimeline',
    'assignmentBaseline', v_teacher->'assignmentBaseline', 'assignmentTimeline', v_teacher->'assignmentTimeline',
    'shifts', v_teacher->'shifts'
  ));
  v_units := coalesce(v_teacher->'units', '[]'::jsonb);
  v_result := jsonb_build_object(
    'schema', v_payload->'schema',
    'people', jsonb_build_array(v_safe_teacher),
    'settings', jsonb_build_object(
      'TK', case when v_units ? 'TK' then jsonb_build_object(
        'start',v_payload->'settings'->'TK'->'start','end',v_payload->'settings'->'TK'->'end',
        'grace',v_payload->'settings'->'TK'->'grace','days',v_payload->'settings'->'TK'->'days',
        'piketStart',v_payload->'settings'->'TK'->'piketStart'
      ) else '{}'::jsonb end,
      'PAUD', case when v_units ? 'PAUD' then jsonb_build_object(
        'start',v_payload->'settings'->'PAUD'->'start','end',v_payload->'settings'->'PAUD'->'end',
        'grace',v_payload->'settings'->'PAUD'->'grace','days',v_payload->'settings'->'PAUD'->'days',
        'piketStart',v_payload->'settings'->'PAUD'->'piketStart'
      ) else '{}'::jsonb end,
      'gps', jsonb_build_object(
        'TK', case when v_units ? 'TK' then v_payload->'settings'->'gps'->'TK' else '{}'::jsonb end,
        'PAUD', case when v_units ? 'PAUD' then v_payload->'settings'->'gps'->'PAUD' else '{}'::jsonb end
      ),
      'name', v_payload->'settings'->'name'
    ),
    'rates', v_payload->'rates',
    'policies55', v_payload->'policies55',
    'piket52', '[]'::jsonb,
    'attendance5', '{}'::jsonb,
    'leaves', '[]'::jsonb,
    'early55', '[]'::jsonb,
    'final', '{}'::jsonb,
    'paid', '{}'::jsonb,
    'verified5', '{}'::jsonb,
    'adjust5', '{}'::jsonb
  );

  for v_day in select key, value from jsonb_each(coalesce(v_payload->'attendance5', '{}'::jsonb)) loop
    v_rows := '{}'::jsonb;
    for v_key, v_value in select key, value from jsonb_each(v_day.value) loop
      if split_part(v_key, '|', 1) = v_teacher_id then
        v_rows := v_rows || jsonb_build_object(v_key, v_value);
      end if;
    end loop;
    if v_rows <> '{}'::jsonb then
      v_result := jsonb_set(v_result, array['attendance5', v_day.key], v_rows, true);
    end if;
  end loop;

  for v_value in select value from jsonb_array_elements(coalesce(v_payload->'leaves', '[]'::jsonb)) as items(value) loop
    if v_value->>'id' = v_teacher_id then
      v_result := jsonb_set(v_result, '{leaves}', (v_result->'leaves') || jsonb_build_array(v_value), true);
    end if;
  end loop;

  for v_value in select value from jsonb_array_elements(coalesce(v_payload->'early55', '[]'::jsonb)) as items(value) loop
    if v_value->>'id' = v_teacher_id then
      v_result := jsonb_set(v_result, '{early55}', (v_result->'early55') || jsonb_build_array(v_value), true);
    end if;
  end loop;

  for v_value in select value from jsonb_array_elements(coalesce(v_payload->'piket52', '[]'::jsonb)) as items(value) loop
    if v_value->>'id'=v_teacher_id then
      v_result := jsonb_set(v_result,'{piket52}',(v_result->'piket52')||jsonb_build_array(v_value),true);
    end if;
  end loop;

  foreach v_section in array array['final', 'paid', 'verified5', 'adjust5'] loop
    for v_key, v_value in select key, value from jsonb_each(coalesce(v_payload->v_section, '{}'::jsonb)) loop
      if right(v_key, length(v_teacher_id) + 1) = '-' || v_teacher_id then
        if v_section = 'final' then
          v_safe_value := jsonb_strip_nulls(jsonb_build_object(
            'id', v_value->'id', 'nama', v_value->'nama', 'jabatan', v_value->'jabatan',
            'units', v_value->'units', 'period', v_value->'period', 'pokok', v_value->'pokok',
            'tunjangan', v_value->'tunjangan', 'cut', v_value->'cut', 'net', v_value->'net',
            'alpa', v_value->'alpa', 'late', v_value->'late', 'extra', v_value->'extra',
            'deductions55', v_value->'deductions55', 'allocation', v_value->'allocation',
            'school', v_value->'school', 'finalized', v_value->'finalized'
          ));
        elsif v_section = 'verified5' then
          v_safe_value := jsonb_build_object('snapshot',v_value->'snapshot','at',v_value->'at');
        elsif v_section = 'adjust5' then
          v_safe_value := v_value;
        else
          v_safe_value := v_value;
        end if;
        v_result := jsonb_set(v_result, array[v_section, v_key], v_safe_value, true);
      end if;
    end loop;
  end loop;
  return v_result;
end;
$$;

create or replace function public.client_save_school_data(
  p_base jsonb, p_next jsonb, p_revision bigint
)
returns table(payload jsonb, revision bigint, updated_at timestamptz, delta jsonb)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(public.current_tk_aba_role(), '') not in ('admin', 'kepala_sekolah') then
    raise exception using errcode = '42501', message = 'Akses admin diperlukan';
  end if;
  return query
  select * from public.simpan_perubahan_relasi(
    p_base, p_next, p_revision,
    (select a.email from public.akun_pengguna a where a.supabase_user_id = auth.uid() and a.active limit 1)
  );
end;
$$;

revoke all on function public.client_admin_school_data() from public, anon;
revoke all on function public.client_teacher_data() from public, anon;
revoke all on function public.client_save_school_data(jsonb, jsonb, bigint) from public, anon;
revoke all on function public.client_link_current_admin() from public, anon;
grant execute on function public.client_admin_school_data() to authenticated;
grant execute on function public.client_teacher_data() to authenticated;
grant execute on function public.client_save_school_data(jsonb, jsonb, bigint) to authenticated;
grant execute on function public.client_link_current_admin() to authenticated;
revoke all on function public.client_link_current_teacher() from public, anon;
grant execute on function public.client_link_current_teacher() to authenticated;
revoke all on function public.client_teacher_profile() from public, anon;
grant execute on function public.client_teacher_profile() to authenticated;
revoke all on function public.track_tk_aba_teacher_password_change() from public, anon, authenticated;
revoke all on function public.client_teacher_password_change_required() from public, anon;
grant execute on function public.client_teacher_password_change_required() to authenticated;
revoke all on function public.client_school_clock() from public, anon;
grant execute on function public.client_school_clock() to authenticated;

comment on column public.akun_pengguna.supabase_user_id is
  'Supabase Auth identity linked by the controlled account migration process; never set from a client request.';
