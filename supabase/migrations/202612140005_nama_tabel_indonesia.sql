-- Rename physical tables to the Indonesian terminology used by the app.
-- SQL functions are rewritten from their current definitions so no English
-- compatibility views or duplicate tables remain in the public schema.
do $$
declare
  fn record;
  name_pair text[];
  function_sql text;
  table_map constant text[][] := array[
    ['school_data', 'cadangan_data_sekolah'],
    ['school_settings', 'pengaturan_sekolah'],
    ['teachers', 'guru'],
    ['teacher_units', 'unit_guru'],
    ['teacher_placements', 'penempatan_guru'],
    ['teacher_placement_history', 'riwayat_penempatan_guru'],
    ['teacher_shifts', 'shift_guru'],
    ['teacher_salary_components', 'komponen_gaji_guru'],
    ['attendance_records', 'absensi'],
    ['attendance_corrections', 'koreksi_absensi'],
    ['leave_requests', 'pengajuan_izin'],
    ['early_leave_requests', 'pengajuan_pulang_awal'],
    ['schedules', 'jadwal_mengajar'],
    ['piket_schedules', 'jadwal_piket'],
    ['holidays', 'hari_libur'],
    ['payroll_records', 'penggajian'],
    ['payroll_adjustments', 'penyesuaian_gaji'],
    ['payroll_verifications', 'verifikasi_gaji'],
    ['school_documents', 'dokumen_sekolah'],
    ['administrative_letters', 'surat_administrasi'],
    ['training_records', 'pelatihan_guru'],
    ['contract_records', 'kontrak_guru'],
    ['performance_reviews', 'penilaian_kinerja'],
    ['audit_logs', 'log_audit'],
    ['school_data_migration_runs', 'riwayat_migrasi_data'],
    ['app_users', 'akun_pengguna'],
    ['app_sessions', 'sesi_pengguna']
  ];
begin
  -- Record function definitions before renaming so their SQL/PLpgSQL source can
  -- be updated to the new identifiers in the same transaction.
  create temporary table _tk_aba_function_defs on commit drop as
    select p.oid, pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_args,
      n.nspname, p.proname, pg_catalog.pg_get_functiondef(p.oid) as definition
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('save_school_data', 'import_school_data_to_relational',
        'export_relational_school_data', 'save_relational_school_data');

  foreach name_pair slice 1 in array table_map loop
    if pg_catalog.to_regclass('public.' || name_pair[1]) is not null
       and pg_catalog.to_regclass('public.' || name_pair[2]) is null then
      execute pg_catalog.format('alter table public.%I rename to %I', name_pair[1], name_pair[2]);
    end if;
  end loop;

  for fn in select * from pg_temp._tk_aba_function_defs loop
    function_sql := fn.definition;
    foreach name_pair slice 1 in array table_map loop
      function_sql := replace(function_sql, 'public.' || name_pair[1] || ' ', 'public.' || name_pair[2] || ' ');
      function_sql := replace(function_sql, 'public.' || name_pair[1] || '.', 'public.' || name_pair[2] || '.');
      function_sql := replace(function_sql, 'public.' || name_pair[1] || ';', 'public.' || name_pair[2] || ';');
    end loop;
    execute function_sql;
  end loop;
end;
$$;

-- Keep direct database access closed after the rename.
revoke all on table public.cadangan_data_sekolah, public.pengaturan_sekolah,
  public.guru, public.unit_guru, public.penempatan_guru, public.riwayat_penempatan_guru,
  public.shift_guru, public.komponen_gaji_guru, public.absensi, public.koreksi_absensi,
  public.pengajuan_izin, public.pengajuan_pulang_awal, public.jadwal_mengajar,
  public.jadwal_piket, public.hari_libur, public.penggajian, public.penyesuaian_gaji,
  public.verifikasi_gaji, public.dokumen_sekolah, public.surat_administrasi,
  public.pelatihan_guru, public.kontrak_guru, public.penilaian_kinerja,
  public.log_audit, public.riwayat_migrasi_data, public.akun_pengguna, public.sesi_pengguna
from public, anon, authenticated, service_role;
