import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
try {
  const { rows } = await pool.query(`
    with payload as (
      select public.export_relational_school_data() as p
    ),
    account_status as (
      select role, count(*)::int as active,
        count(*) filter (where supabase_user_id is not null)::int as linked
      from public.akun_pengguna where active group by role
    ),
    required_functions as (
      select
        to_regprocedure('public.client_admin_school_data()') is not null as admin_data,
        to_regprocedure('public.client_teacher_data()') is not null as teacher_data,
        to_regprocedure('public.client_save_school_data(jsonb,jsonb,bigint)') is not null as admin_save,
        to_regprocedure('public.client_teacher_attendance_action(text,text,jsonb)') is not null as teacher_attendance,
        to_regprocedure('public.client_teacher_leave_request(text,text,date,date,text)') is not null as teacher_leave,
        to_regprocedure('public.client_teacher_early_leave_request(text,date,time,text)') is not null as teacher_early_leave,
        has_function_privilege('authenticated','public.client_teacher_attendance_action(text,text,jsonb)','EXECUTE') as teacher_can_attend,
        has_function_privilege('authenticated','public.client_teacher_leave_request(text,text,date,date,text)','EXECUTE') as teacher_can_request_leave,
        has_table_privilege('authenticated','public.absensi','SELECT') as direct_attendance_table_read
    ),
    auth_link_status as (
      select count(*) filter (
        where u.id is null
          or (a.role in ('admin','kepala_sekolah') and lower(u.email)<>lower(a.email))
          or (a.role='guru' and lower(u.email)<>lower('guru.'||a.login_id||'@tk-aba.local'))
      )::int as mismatched_active_links
      from public.akun_pengguna a
      left join auth.users u on u.id=a.supabase_user_id
      where a.active
    ),
    gps_status as (
      select jsonb_build_object(
        'TK', jsonb_build_object(
          'enabled',coalesce((p->'settings'->'gps'->'TK'->>'enabled')::boolean,false),
          'named',coalesce(length(trim(p->'settings'->'gps'->'TK'->>'name'))>0,false),
          'coordinates',p->'settings'->'gps'->'TK'->>'latitude' is not null and p->'settings'->'gps'->'TK'->>'longitude' is not null,
          'radius',p->'settings'->'gps'->'TK'->>'radiusMeters'
        ),
        'PAUD', jsonb_build_object(
          'enabled',coalesce((p->'settings'->'gps'->'PAUD'->>'enabled')::boolean,false),
          'named',coalesce(length(trim(p->'settings'->'gps'->'PAUD'->>'name'))>0,false),
          'coordinates',p->'settings'->'gps'->'PAUD'->>'latitude' is not null and p->'settings'->'gps'->'PAUD'->>'longitude' is not null,
          'radius',p->'settings'->'gps'->'PAUD'->>'radiusMeters'
        )
      ) as status from payload
    ),
    shift_status as (
      select jsonb_build_object(
        'TK',jsonb_build_object('start',p->'settings'->'TK'->>'start','end',p->'settings'->'TK'->>'end','daysConfigured',jsonb_typeof(p->'settings'->'TK'->'days')='array'),
        'PAUD',jsonb_build_object('start',p->'settings'->'PAUD'->>'start','end',p->'settings'->'PAUD'->>'end','daysConfigured',jsonb_typeof(p->'settings'->'PAUD'->'days')='array')
      ) as status from payload
    ),
    teacher_status as (
      select jsonb_build_object(
        'active',count(*) filter (where person->>'status'='Aktif' and coalesce((person->>'archived')::boolean,false)=false)::int,
        'mobileDataComplete',count(*) filter (where person->>'status'='Aktif' and person->>'kontak' is not null and person->>'birth' is not null)::int,
        'unitsConfigured',count(*) filter (where jsonb_array_length(coalesce(person->'units','[]'::jsonb))>0)::int
      ) as status
      from payload cross join lateral jsonb_array_elements(payload.p->'people') as people(person)
    )
    select
      (select coalesce(jsonb_object_agg(role,jsonb_build_object('active',active,'linked',linked)),'{}'::jsonb) from account_status) as accounts,
      (select mismatched_active_links from auth_link_status) as mismatched_auth_links,
      (select row_to_json(required_functions) from required_functions) as functions,
      (select status from gps_status) as gps,
      (select status from shift_status) as shifts,
      (select status from teacher_status) as teachers,
      (select count(*)::int from public.absensi) as attendance_records,
      (select count(*)::int from public.pengajuan_izin) as leave_requests,
      (select count(*)::int from public.pengajuan_pulang_awal) as early_leave_requests,
      (select count(*)::int from public.penggajian where state='final') as final_payroll_periods,
      (select b.revision from public.cadangan_data_sekolah b where b.id='tk-aba') as snapshot_revision,
      (select b.payload = p.p from public.cadangan_data_sekolah b cross join payload p where b.id='tk-aba') as snapshot_matches_export
  `);
  console.log(JSON.stringify(rows[0]));
} finally {
  await pool.end();
}
