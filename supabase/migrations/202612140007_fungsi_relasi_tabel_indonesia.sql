-- Rewrite data functions so their SQL definitions reference Indonesian tables.
-- Function names, columns and JSON API keys remain unchanged for compatibility.
do $$
declare
  fungsi record;
  pasangan text[];
  definisi text;
  peta constant text[][] := array[
    ['school_data_migration_runs','riwayat_migrasi_data'],
    ['teacher_placement_history','riwayat_penempatan_guru'],
    ['teacher_salary_components','komponen_gaji_guru'],
    ['administrative_letters','surat_administrasi'],
    ['attendance_corrections','koreksi_absensi'],
    ['payroll_verifications','verifikasi_gaji'],
    ['payroll_adjustments','penyesuaian_gaji'],
    ['early_leave_requests','pengajuan_pulang_awal'],
    ['performance_reviews','penilaian_kinerja'],
    ['school_documents','dokumen_sekolah'],
    ['teacher_placements','penempatan_guru'],
    ['piket_schedules','jadwal_piket'],
    ['teacher_units','unit_guru'],
    ['teacher_shifts','shift_guru'],
    ['training_records','pelatihan_guru'],
    ['contract_records','kontrak_guru'],
    ['payroll_records','penggajian'],
    ['attendance_records','absensi'],
    ['leave_requests','pengajuan_izin'],
    ['school_settings','pengaturan_sekolah'],
    ['teachers','guru'],
    ['schedules','jadwal_mengajar'],
    ['holidays','hari_libur'],
    ['audit_logs','log_audit'],
    ['app_sessions','sesi_pengguna'],
    ['app_users','akun_pengguna'],
    ['school_data','cadangan_data_sekolah']
  ];
begin
  for fungsi in
    select p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid) as args,
      pg_catalog.pg_get_functiondef(p.oid) as source
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public'
      and p.proname in ('save_school_data','import_school_data_to_relational','export_relational_school_data','save_relational_school_data')
  loop
    definisi := fungsi.source;
    foreach pasangan slice 1 in array peta loop
      definisi := replace(definisi,'public.'||pasangan[1]||' ','public.'||pasangan[2]||' ');
      definisi := replace(definisi,'public.'||pasangan[1]||'.','public.'||pasangan[2]||'.');
      definisi := replace(definisi,'public.'||pasangan[1]||';','public.'||pasangan[2]||';');
      definisi := replace(definisi,'public.'||pasangan[1]||')','public.'||pasangan[2]||')');
      definisi := replace(definisi,'public.'||pasangan[1]||'\n','public.'||pasangan[2]||E'\n');
      definisi := replace(definisi,'public.'||pasangan[1]||' as ','public.'||pasangan[2]||' as ');
      definisi := replace(definisi,'public.'||pasangan[1]||chr(10),'public.'||pasangan[2]||chr(10));
    end loop;
    execute definisi;
  end loop;
end;
$$;

revoke all on function public.import_school_data_to_relational() from public, anon, authenticated, service_role;
revoke all on function public.export_relational_school_data() from public, anon, authenticated, service_role;
revoke all on function public.save_relational_school_data(jsonb,bigint,text) from public, anon, authenticated, service_role;
