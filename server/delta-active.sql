CREATE OR REPLACE FUNCTION public.simpan_perubahan_relasi(p_dasar jsonb, p_baru jsonb, p_revisi bigint, p_pelaku text)
 RETURNS TABLE(payload jsonb, revision bigint, updated_at timestamp with time zone, delta jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_revision bigint;
  v_next_revision bigint;
  v_new_revision bigint;
  v_teacher_id text;
  v_key text;
  v_section text;
  v_day text;
  v_unit text;
  v_row jsonb;
  v_old jsonb;
  v_settings_changed boolean;
  v_teachers_changed boolean;
  v_attendance_changed boolean;
  v_schedules_changed boolean;
  v_leaves_changed boolean;
  v_inserted integer := 0;
  v_updated integer := 0;
  v_deleted integer := 0;
  v_delta jsonb;
  v_payload_hash text;
  v_result jsonb;
  v_hash text;
begin
  if jsonb_typeof(p_dasar)<>'object' or jsonb_typeof(p_baru)<>'object'
     or p_baru->>'schema' is distinct from '5' or jsonb_typeof(p_baru->'people')<>'array' then
    raise exception using errcode='22023',message='Payload delta tidak valid (schema harus 5)';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-save'));
  select b.revision into v_revision from public.cadangan_data_sekolah b where b.id='tk-aba' for update;
  if v_revision is null or v_revision is distinct from p_revisi then raise exception using errcode='40001',message='Revision data berubah; muat ulang sebelum menyimpan'; end if;
  if p_dasar is distinct from (select b.payload from public.cadangan_data_sekolah b where b.id='tk-aba') then raise exception using errcode='40001',message='Snapshot dasar tidak cocok dengan revision aktif'; end if;
  if not exists(select 1 from public.pengaturan_sekolah s where s.school_id='tk-aba') then raise exception using errcode='55000',message='Tabel relasional belum diimpor'; end if;
  if p_baru=p_dasar then return query select b.payload,b.revision,b.updated_at,jsonb_build_object('unchanged',true,'inserted',0,'updated',0,'deleted',0) from public.cadangan_data_sekolah b where b.id='tk-aba';return;end if;

  v_settings_changed:=p_dasar->'settings' is distinct from p_baru->'settings' or p_dasar->'rates' is distinct from p_baru->'rates';
  v_teachers_changed:=p_dasar->'people' is distinct from p_baru->'people';
  v_attendance_changed:=p_dasar->'attendance5' is distinct from p_baru->'attendance5';
  v_schedules_changed:=p_dasar->'schedules' is distinct from p_baru->'schedules';
  v_leaves_changed:=p_dasar->'leaves' is distinct from p_baru->'leaves';

  if p_dasar->'abs' is distinct from p_baru->'abs' or
     p_dasar->'piket52' is distinct from p_baru->'piket52' or
     p_dasar->'early55' is distinct from p_baru->'early55' or
     p_dasar->'holidays5' is distinct from p_baru->'holidays5' or
     p_dasar->'documents' is distinct from p_baru->'documents' or
     p_dasar->'letters5' is distinct from p_baru->'letters5' or
     p_dasar->'training5' is distinct from p_baru->'training5' or
     p_dasar->'contracts5' is distinct from p_baru->'contracts5' or
     p_dasar->'reviews5' is distinct from p_baru->'reviews5' or
     p_dasar->'corrections5' is distinct from p_baru->'corrections5' or
     p_dasar->'final' is distinct from p_baru->'final' or
     p_dasar->'paid' is distinct from p_baru->'paid' or
     p_dasar->'verified5' is distinct from p_baru->'verified5' or
     p_dasar->'adjust5' is distinct from p_baru->'adjust5' or
     p_dasar->'audit5' is distinct from p_baru->'audit5' then
    raise exception using errcode='0A000',message='Module ini memakai save kompatibilitas atomik sampai mapper delta diuji';
  end if;

  if v_settings_changed then
    update public.pengaturan_sekolah set settings=p_baru->'settings',payroll_rates=p_baru->'rates',updated_at=now() where school_id='tk-aba';
    v_updated:=v_updated+1;
  end if;

  if v_teachers_changed then
    for v_teacher_id in select old_rows.value->>'id' from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) old_rows(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) new_rows(value) where new_rows.value->>'id'=old_rows.value->>'id') loop
      delete from public.guru g where g.id=v_teacher_id;v_deleted:=v_deleted+1;
    end loop;
    for v_row in select new_rows.value from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) new_rows(value) loop
      v_teacher_id:=v_row->>'id';
      if not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) old_rows(value) where old_rows.value->>'id'=v_teacher_id and old_rows.value=v_row) then
        insert into public.guru(id,nik,nip,name,email,teacher_type,status,started_on,address,contact,education,certification,base_salary,allowance,leave_quota,archived,allocation,allocation_confirmed,history_data,legacy_fields)
        values(v_teacher_id,coalesce(v_row->>'nik',''),coalesce(v_row->>'nip',''),coalesce(v_row->>'nama',''),coalesce(v_row->>'email',''),coalesce(v_row->>'tipe',''),coalesce(v_row->>'status',''),coalesce(v_row->>'mulai',''),coalesce(v_row->>'alamat',''),coalesce(v_row->>'kontak',''),coalesce(v_row->>'pendidikan',''),coalesce(v_row->>'sertifikasi',''),coalesce(nullif(v_row->>'pokok','')::numeric,0),coalesce(nullif(v_row->>'tunjangan','')::numeric,0),coalesce(nullif(v_row->>'leaveQuota','')::integer,12),coalesce((v_row->>'archived')::boolean,false),coalesce(nullif(v_row->>'allocation','')::numeric,50),coalesce((v_row->>'allocationConfirmed')::boolean,false),jsonb_strip_nulls(jsonb_build_object('assignmentBaseline',v_row->'assignmentBaseline','assignmentTimeline',v_row->'assignmentTimeline','salaryBaseline',v_row->'salaryBaseline','salaryTimeline',v_row->'salaryTimeline')),v_row-array['id','nik','nip','nama','email','tipe','status','mulai','alamat','kontak','pendidikan','sertifikasi','pokok','tunjangan','leaveQuota','archived','allocation','allocationConfirmed','units','placements','placementHistory','assignmentBaseline','assignmentTimeline','salaryBaseline','salaryTimeline','shifts','components'])
        on conflict(id) do update set nik=excluded.nik,nip=excluded.nip,name=excluded.name,email=excluded.email,teacher_type=excluded.teacher_type,status=excluded.status,started_on=excluded.started_on,address=excluded.address,contact=excluded.contact,education=excluded.education,certification=excluded.certification,base_salary=excluded.base_salary,allowance=excluded.allowance,leave_quota=excluded.leave_quota,archived=excluded.archived,allocation=excluded.allocation,allocation_confirmed=excluded.allocation_confirmed,history_data=excluded.history_data,legacy_fields=excluded.legacy_fields,updated_at=now();
        if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) old_rows(value) where old_rows.value->>'id'=v_teacher_id) then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
      end if;
    end loop;

    -- Replace only changed child rows belonging to teachers whose source object changed.
    for v_teacher_id in select p->>'id' from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) p where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) n where n->>'id'=p->>'id' and n=p)
      union select p->>'id' from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) p where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) n where n->>'id'=p->>'id' and n=p) loop
      delete from public.unit_guru u where u.teacher_id=v_teacher_id and not exists(select 1 from jsonb_array_elements_text(coalesce(v_new->'units','[]'::jsonb)) x(value) where x.value=u.unit);
      delete from public.penempatan_guru x where x.teacher_id=v_teacher_id;
      delete from public.shift_guru x where x.teacher_id=v_teacher_id;
      delete from public.komponen_gaji_guru x where x.teacher_id=v_teacher_id;
      select value into v_row from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) x(value) where x.value->>'id'=v_teacher_id;
      if v_row is not null then
        for v_unit in select value from jsonb_array_elements_text(coalesce(v_row->'units','[]'::jsonb)) x(value) loop insert into public.unit_guru values(v_teacher_id,v_unit);end loop;
        for v_key,v_row in select key,value from jsonb_each(coalesce(v_row->'placements','{}'::jsonb)) x loop if v_key in('TK','PAUD') then insert into public.penempatan_guru(teacher_id,unit,placement) values(v_teacher_id,v_key,v_row);end if;end loop;
      end if;
    end loop;
  end if;

  if v_attendance_changed then
    for v_day,v_old in select key,value from jsonb_each(coalesce(p_dasar->'attendance5','{}'::jsonb)) x loop
      for v_key,v_row in select key,value from jsonb_each(v_old) x loop
        if not coalesce(p_baru->'attendance5'->v_day,'{}'::jsonb) ? v_key then delete from public.absensi a where a.work_date=v_day::date and a.teacher_id=split_part(v_key,'|',1) and a.unit=split_part(v_key,'|',2);v_deleted:=v_deleted+1;end if;
      end loop;
    end loop;
    for v_day,v_old in select key,value from jsonb_each(coalesce(p_baru->'attendance5','{}'::jsonb)) x loop
      for v_key,v_row in select key,value from jsonb_each(v_old) x loop
        if p_dasar->'attendance5'->v_day->v_key is distinct from v_row then
          v_teacher_id:=split_part(v_key,'|',1);v_unit:=split_part(v_key,'|',2);
          insert into public.absensi as current_row(work_date,teacher_id,unit,status,check_in,check_out,note,verified,snapshot,source_key,legacy_record)
          values(v_day::date,v_teacher_id,v_unit,coalesce(v_row->>'status','Belum Absen'),nullif(v_row->>'masuk','')::time,nullif(v_row->>'pulang','')::time,coalesce(v_row->>'ket',''),coalesce((v_row->>'verified')::boolean,false),v_row,v_key,v_row)
          on conflict(work_date,teacher_id,unit) do update set status=excluded.status,check_in=excluded.check_in,check_out=excluded.check_out,note=excluded.note,verified=excluded.verified,snapshot=excluded.snapshot,source_key=excluded.source_key,legacy_record=excluded.legacy_record,updated_at=now()
          where current_row.legacy_record is distinct from excluded.legacy_record;
          if p_dasar->'attendance5'->v_day->v_key is null then v_inserted:=v_inserted+1;else v_updated:=v_updated+1;end if;
        end if;
      end loop;
    end loop;
  end if;

  if v_schedules_changed then
    for v_row in select value from jsonb_array_elements(coalesce(p_dasar->'schedules','[]'::jsonb)) x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'schedules','[]'::jsonb)) n where n->>'rid'=x.value->>'rid') loop delete from public.jadwal_mengajar s where s.rid=v_row->>'rid';v_deleted:=v_deleted+1;end loop;
    for v_row in select value from jsonb_array_elements(coalesce(p_baru->'schedules','[]'::jsonb)) x where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'schedules','[]'::jsonb)) o where o->>'rid'=x.value->>'rid' and o=x.value) loop
      insert into public.jadwal_mengajar as current_row(rid,teacher_id,unit,weekday,start_date,end_date,start_time,end_time,schedule,source_record) values(v_row->>'rid',nullif(v_row->>'id',''),nullif(v_row->>'unit',''),nullif(v_row->>'weekday','')::smallint,nullif(v_row->>'date','')::date,nullif(v_row->>'end','')::date,nullif(v_row->>'time','')::time,nullif(v_row->>'finish','')::time,v_row,v_row) on conflict(rid) do update set teacher_id=excluded.teacher_id,unit=excluded.unit,weekday=excluded.weekday,start_date=excluded.start_date,end_date=excluded.end_date,start_time=excluded.start_time,end_time=excluded.end_time,schedule=excluded.schedule,source_record=excluded.source_record where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'schedules','[]'::jsonb)) o where o->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if v_leaves_changed then
    for v_row in select value from jsonb_array_elements(coalesce(p_dasar->'leaves','[]'::jsonb)) x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'leaves','[]'::jsonb)) n where n->>'rid'=x.value->>'rid') loop delete from public.pengajuan_izin l where l.rid=v_row->>'rid';v_deleted:=v_deleted+1;end loop;
    for v_row in select value from jsonb_array_elements(coalesce(p_baru->'leaves','[]'::jsonb)) x where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'leaves','[]'::jsonb)) o where o->>'rid'=x.value->>'rid' and o=x.value) loop
      insert into public.pengajuan_izin as current_row(rid,teacher_id,unit,kind,start_date,end_date,note,status,decided_at,legacy_fields,source_record) values(v_row->>'rid',v_row->>'id',nullif(v_row->>'unit',''),coalesce(v_row->>'kind',''),(v_row->>'date')::date,coalesce(nullif(v_row->>'end','')::date,(v_row->>'date')::date),coalesce(v_row->>'note',''),coalesce(v_row->>'status','Menunggu'),nullif(v_row->>'decidedAt','')::timestamptz,v_row-array['rid','id','unit','kind','date','end','note','status','decidedAt'],v_row) on conflict(rid) do update set teacher_id=excluded.teacher_id,unit=excluded.unit,kind=excluded.kind,start_date=excluded.start_date,end_date=excluded.end_date,note=excluded.note,status=excluded.status,decided_at=excluded.decided_at,legacy_fields=excluded.legacy_fields,source_record=excluded.source_record where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'leaves','[]'::jsonb)) o where o->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  -- Modules without a record-level mapper stay on the full atomic fallback.
  foreach v_section in array array['abs','piket52','early55','holidays5','documents','letters5','training5','contracts5','reviews5','corrections5','final','paid','verified5','adjust5','audit5'] loop
    if p_dasar->v_section is distinct from p_baru->v_section then raise exception using errcode='0A000',message='Delta belum tersedia untuk section '||v_section;end if;
  end loop;
  if p_dasar->'settings' is distinct from p_baru->'settings' or p_dasar->'rates' is distinct from p_baru->'rates' then update public.pengaturan_sekolah set settings=p_baru->'settings',payroll_rates=p_baru->'rates',updated_at=now() where school_id='tk-aba';v_updated:=v_updated+1;end if;
  v_payload_hash:=pg_catalog.md5(p_baru::text);
  update public.cadangan_data_sekolah d set payload=p_baru,revision=d.revision+1,updated_at=now(),updated_by=p_pelaku where d.id='tk-aba' returning d.revision into v_next_revision;
  v_result:=jsonb_build_object('inserted',v_inserted,'updated',v_updated,'deleted',v_deleted,'full_rewrite',false);
  insert into public.riwayat_migrasi_data(source_revision,source_hash,imported_by,result) values(v_next_revision,v_payload_hash,p_pelaku,jsonb_build_object('operation','relational_delta','delta',v_result)) on conflict(source_hash) do nothing;
  return query select p_baru,v_next_revision,now(),v_result;
end;
$function$
