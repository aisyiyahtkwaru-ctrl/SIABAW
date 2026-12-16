create or replace function public.simpan_perubahan_relasi(
  p_dasar jsonb,
  p_baru jsonb,
  p_revisi bigint,
  p_pelaku text
)
returns table(payload jsonb,revision bigint,updated_at timestamptz,delta jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_revision bigint;
  v_database_base jsonb;
  v_next_revision bigint;
  v_new_revision bigint;
  v_teacher_id text;
  v_key text;
  v_month text;
  v_section text;
  v_day text;
  v_unit text;
  v_row jsonb;
  v_old jsonb;
  v_new jsonb;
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
  v_adjustment jsonb;
begin
  if jsonb_typeof(p_dasar)<>'object' or jsonb_typeof(p_baru)<>'object'
     or p_baru->>'schema' is distinct from '5' or jsonb_typeof(p_baru->'people')<>'array' then
    raise exception using errcode='22023',message='Payload delta tidak valid (schema harus 5)';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-save'));
  select b.revision,b.payload into v_revision,v_database_base from public.cadangan_data_sekolah b where b.id='tk-aba' for update;
  if v_revision is null or v_revision is distinct from p_revisi then raise exception using errcode='40001',message='Revision data berubah; muat ulang sebelum menyimpan'; end if;
  -- The client revision is authoritative for optimistic concurrency. Use the
  -- locked server snapshot as the delta base to avoid JSON serialization-order
  -- differences between a browser and PostgreSQL.
  p_dasar:=v_database_base;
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
     p_dasar->'adjust5' is distinct from p_baru->'adjust5' then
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

    -- Diff each changed teacher's child rows independently.
    for v_teacher_id in select p->>'id' from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) p where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) n where n->>'id'=p->>'id' and n=p)
      union select p->>'id' from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) p where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) n where n->>'id'=p->>'id' and n=p) loop
      select value into v_row from jsonb_array_elements(coalesce(p_baru->'people','[]'::jsonb)) x(value) where x.value->>'id'=v_teacher_id;
      select value into v_old from jsonb_array_elements(coalesce(p_dasar->'people','[]'::jsonb)) x(value) where x.value->>'id'=v_teacher_id;
      if v_row is not null then
        if v_old->'placementHistory' is distinct from v_row->'placementHistory' then
          delete from public.riwayat_penempatan_guru h where h.teacher_id=v_teacher_id
            and not exists(select 1 from jsonb_array_elements(coalesce(v_row->'placementHistory','[]'::jsonb)) x(value) where x.value=h.history);
          for v_new in select value from jsonb_array_elements(coalesce(v_row->'placementHistory','[]'::jsonb)) x(value)
            where not exists(select 1 from public.riwayat_penempatan_guru h where h.teacher_id=v_teacher_id and h.history=x.value) loop
            insert into public.riwayat_penempatan_guru(teacher_id,effective_date,effective_month,history)
            values(v_teacher_id,nullif(v_new->>'date','')::date,nullif(v_new->>'month',''),v_new);
          end loop;
        end if;
        if v_old->'units' is distinct from v_row->'units' then
          delete from public.unit_guru u where u.teacher_id=v_teacher_id and not exists(select 1 from jsonb_array_elements_text(coalesce(v_row->'units','[]'::jsonb)) x(value) where x.value=u.unit);
          for v_unit in select value from jsonb_array_elements_text(coalesce(v_row->'units','[]'::jsonb)) x(value) loop insert into public.unit_guru(teacher_id,unit) values(v_teacher_id,v_unit) on conflict(teacher_id,unit) do nothing;end loop;
        end if;
        if v_old->'placements' is distinct from v_row->'placements' then
          delete from public.penempatan_guru pl where pl.teacher_id=v_teacher_id and not(coalesce(v_row->'placements','{}'::jsonb)?pl.unit);
          for v_key,v_new in select key,value from jsonb_each(coalesce(v_row->'placements','{}'::jsonb)) x loop
            if v_key in('TK','PAUD') then insert into public.penempatan_guru as existing(teacher_id,unit,placement) values(v_teacher_id,v_key,v_new) on conflict(teacher_id,unit) do update set placement=excluded.placement where existing.placement is distinct from excluded.placement;end if;
          end loop;
        end if;
        if v_old->'shifts' is distinct from v_row->'shifts' then
          delete from public.shift_guru sh where sh.teacher_id=v_teacher_id and not(coalesce(v_row->'shifts','{}'::jsonb)?sh.unit);
          for v_key,v_new in select key,value from jsonb_each(coalesce(v_row->'shifts','{}'::jsonb)) x loop
            if v_key in('TK','PAUD') then insert into public.shift_guru as existing(teacher_id,unit,shift) values(v_teacher_id,v_key,v_new) on conflict(teacher_id,unit) do update set shift=excluded.shift where existing.shift is distinct from excluded.shift;end if;
          end loop;
        end if;
        if v_old->'components' is distinct from v_row->'components' then
          delete from public.komponen_gaji_guru c where c.teacher_id=v_teacher_id and not exists(select 1 from jsonb_array_elements(coalesce(v_row->'components','[]'::jsonb)) x(value) where coalesce(x.value->>'rid',v_teacher_id||'-komponen-'||pg_catalog.md5(x.value::text))=c.id);
          for v_new in select value from jsonb_array_elements(coalesce(v_row->'components','[]'::jsonb)) x(value) loop
            insert into public.komponen_gaji_guru as existing(id,teacher_id,label,kind,amount,legacy_fields) values(coalesce(v_new->>'rid',v_teacher_id||'-komponen-'||pg_catalog.md5(v_new::text)),v_teacher_id,coalesce(v_new->>'label',''),coalesce(v_new->>'kind',''),coalesce(nullif(v_new->>'amount','')::numeric,0),v_new-array['rid','label','kind','amount']) on conflict(id) do update set label=excluded.label,kind=excluded.kind,amount=excluded.amount,legacy_fields=excluded.legacy_fields where existing.label is distinct from excluded.label or existing.kind is distinct from excluded.kind or existing.amount is distinct from excluded.amount or existing.legacy_fields is distinct from excluded.legacy_fields;
          end loop;
        end if;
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

  if p_dasar->'piket52' is distinct from p_baru->'piket52' then
    delete from public.jadwal_piket x where not exists(
      select 1 from jsonb_array_elements(coalesce(p_baru->'piket52','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'piket52','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'piket52','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.jadwal_piket as current_row(rid,teacher_id,unit,weekday,work_date,start_time,piket,source_record)
      values(v_row->>'rid',v_row->>'id',v_row->>'unit',nullif(v_row->>'weekday','')::smallint,nullif(v_row->>'date','')::date,nullif(v_row->>'start','')::time,v_row,v_row)
      on conflict(rid) do update set teacher_id=excluded.teacher_id,unit=excluded.unit,weekday=excluded.weekday,work_date=excluded.work_date,start_time=excluded.start_time,piket=excluded.piket,source_record=excluded.source_record
      where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'piket52','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'early55' is distinct from p_baru->'early55' then
    delete from public.pengajuan_pulang_awal x where not exists(
      select 1 from jsonb_array_elements(coalesce(p_baru->'early55','[]'::jsonb)) n(value) where n.value->>'rid'=x.id);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'early55','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'early55','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.pengajuan_pulang_awal as current_row(id,teacher_id,unit,work_date,requested_time,note,status,decided_at,source_record)
      values(v_row->>'rid',v_row->>'id',v_row->>'unit',(v_row->>'date')::date,(v_row->>'time')::time,coalesce(v_row->>'note',''),coalesce(v_row->>'status','Menunggu'),nullif(v_row->>'decidedAt','')::timestamptz,v_row)
      on conflict(id) do update set teacher_id=excluded.teacher_id,unit=excluded.unit,work_date=excluded.work_date,requested_time=excluded.requested_time,note=excluded.note,status=excluded.status,decided_at=excluded.decided_at,source_record=excluded.source_record
      where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'early55','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'holidays5' is distinct from p_baru->'holidays5' then
    delete from public.hari_libur x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'holidays5','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'holidays5','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'holidays5','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.hari_libur as current_row(rid,holiday_date,unit,name,holiday,source_record)
      values(v_row->>'rid',(v_row->>'date')::date,coalesce(v_row->>'unit','Semua'),coalesce(v_row->>'name',''),v_row,v_row)
      on conflict(rid) do update set holiday_date=excluded.holiday_date,unit=excluded.unit,name=excluded.name,holiday=excluded.holiday,source_record=excluded.source_record
      where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'holidays5','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'documents' is distinct from p_baru->'documents' then
    delete from public.dokumen_sekolah x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'documents','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'documents','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'documents','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.dokumen_sekolah as current_row(rid,teacher_id,document,created_at,source_record)
      values(v_row->>'rid',nullif(v_row->>'id',''),v_row,nullif(v_row->>'createdAt','')::timestamptz,v_row)
      on conflict(rid) do update set teacher_id=excluded.teacher_id,document=excluded.document,created_at=excluded.created_at,source_record=excluded.source_record
      where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'documents','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'letters5' is distinct from p_baru->'letters5' then
    delete from public.surat_administrasi x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'letters5','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'letters5','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'letters5','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.surat_administrasi as current_row(rid,teacher_id,letter,created_at,source_record)
      values(v_row->>'rid',nullif(v_row->>'id',''),v_row,nullif(v_row->>'createdAt','')::timestamptz,v_row)
      on conflict(rid) do update set teacher_id=excluded.teacher_id,letter=excluded.letter,created_at=excluded.created_at,source_record=excluded.source_record
      where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'letters5','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'training5' is distinct from p_baru->'training5' then
    delete from public.pelatihan_guru x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'training5','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'training5','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'training5','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.pelatihan_guru as current_row(rid,teacher_id,training,source_record) values(v_row->>'rid',nullif(v_row->>'id',''),v_row,v_row)
      on conflict(rid) do update set teacher_id=excluded.teacher_id,training=excluded.training,source_record=excluded.source_record where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'training5','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'contracts5' is distinct from p_baru->'contracts5' then
    delete from public.kontrak_guru x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'contracts5','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'contracts5','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'contracts5','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.kontrak_guru as current_row(rid,teacher_id,contract,source_record) values(v_row->>'rid',v_row->>'id',v_row,v_row)
      on conflict(rid) do update set teacher_id=excluded.teacher_id,contract=excluded.contract,source_record=excluded.source_record where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'contracts5','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'reviews5' is distinct from p_baru->'reviews5' then
    delete from public.penilaian_kinerja x where not exists(select 1 from jsonb_array_elements(coalesce(p_baru->'reviews5','[]'::jsonb)) n(value) where n.value->>'rid'=x.rid);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'reviews5','[]'::jsonb)) n(value)
      where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'reviews5','[]'::jsonb)) o(value) where o.value->>'rid'=n.value->>'rid' and o.value=n.value) loop
      insert into public.penilaian_kinerja as current_row(rid,teacher_id,review,source_record) values(v_row->>'rid',v_row->>'id',v_row,v_row)
      on conflict(rid) do update set teacher_id=excluded.teacher_id,review=excluded.review,source_record=excluded.source_record where current_row.source_record is distinct from excluded.source_record;
      if exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'reviews5','[]'::jsonb)) o(value) where o.value->>'rid'=v_row->>'rid') then v_updated:=v_updated+1;else v_inserted:=v_inserted+1;end if;
    end loop;
  end if;

  if p_dasar->'final' is distinct from p_baru->'final' or p_dasar->'paid' is distinct from p_baru->'paid' then
    for v_key,v_row in select old_final.key,old_final.value from jsonb_each(coalesce(p_dasar->'final','{}'::jsonb)) old_final(key,value) loop
      if not (coalesce(p_baru->'final','{}'::jsonb) ? v_key) or (p_baru->'final'->v_key is distinct from v_row) then
        raise exception using errcode='0A000',message='Snapshot penggajian final bersifat tetap; perubahan memakai save kompatibilitas';
      end if;
    end loop;
    for v_key,v_row in select paid_row.key,paid_row.value from jsonb_each(coalesce(p_baru->'paid','{}'::jsonb)) paid_row(key,value) loop
      if not (coalesce(p_dasar->'paid','{}'::jsonb) ? v_key) or (p_dasar->'paid'->v_key is distinct from v_row) then
        v_month:=left(v_key,7);v_teacher_id:=substr(v_key,9);
        insert into public.penggajian as current_row(teacher_id,payroll_month,state,snapshot,finalized_at,paid_at,payment_details)
        values(v_teacher_id,v_month,case when p_baru->'final' ? v_key then 'final' else 'draft' end,
          coalesce(p_baru->'final'->v_key,'{}'::jsonb),nullif(p_baru->'final'->v_key->>'finalized','')::timestamptz,
          case when jsonb_typeof(v_row)='string' then (v_row#>>'{}')::date else nullif(v_row->>'date','')::date end,v_row)
        on conflict on constraint penggajian_pkey do update set paid_at=excluded.paid_at,payment_details=excluded.payment_details
        where current_row.paid_at is distinct from excluded.paid_at or current_row.payment_details is distinct from excluded.payment_details;
        v_updated:=v_updated+1;
      end if;
    end loop;
    for v_key,v_row in select old_paid.key,old_paid.value from jsonb_each(coalesce(p_dasar->'paid','{}'::jsonb)) old_paid(key,value) loop
      if not (coalesce(p_baru->'paid','{}'::jsonb) ? v_key) then
        v_month:=left(v_key,7);v_teacher_id:=substr(v_key,9);
        if coalesce(p_baru->'final','{}'::jsonb) ? v_key then
          update public.penggajian set paid_at=null,payment_details=null where teacher_id=v_teacher_id and payroll_month=v_month;
        else
          delete from public.penggajian where teacher_id=v_teacher_id and payroll_month=v_month and state='draft';
        end if;
        v_deleted:=v_deleted+1;
      end if;
    end loop;
  end if;

  if p_dasar->'verified5' is distinct from p_baru->'verified5' then
    delete from public.verifikasi_gaji old_ver
    where not exists(select 1 from jsonb_each(coalesce(p_baru->'verified5','{}'::jsonb)) x(key,value)
      where substring(x.key from 9)=old_ver.teacher_id and left(x.key,7)=old_ver.payroll_month);
    for v_key,v_row in select x.key,x.value from jsonb_each(coalesce(p_baru->'verified5','{}'::jsonb)) x(key,value)
      where not exists(select 1 from jsonb_each(coalesce(p_dasar->'verified5','{}'::jsonb)) old_x(key,value) where old_x.key=x.key and old_x.value=x.value) loop
      insert into public.verifikasi_gaji as current_ver(teacher_id,payroll_month,snapshot,verified_at,source_record)
      values(substr(v_key,9),left(v_key,7),coalesce(v_row->>'snapshot',''),coalesce(nullif(v_row->>'at','')::timestamptz,now()),v_row)
      on conflict on constraint verifikasi_gaji_pkey do update set snapshot=excluded.snapshot,verified_at=excluded.verified_at,source_record=excluded.source_record
      where current_ver.source_record is distinct from excluded.source_record;
      v_updated:=v_updated+1;
    end loop;
  end if;

  if p_dasar->'adjust5' is distinct from p_baru->'adjust5' then
    delete from public.penyesuaian_gaji a where not exists(
      select 1 from jsonb_each(coalesce(p_baru->'adjust5','{}'::jsonb)) periods(key,value)
      cross join lateral jsonb_array_elements(periods.value) records(value) where records.value->>'rid'=a.id);
    for v_key,v_row in select periods.key,periods.value from jsonb_each(coalesce(p_baru->'adjust5','{}'::jsonb)) periods(key,value) loop
      for v_adjustment in select adjustment_rows.value from jsonb_array_elements(v_row) as adjustment_rows(value)
        where not exists(select 1 from jsonb_array_elements(coalesce(p_dasar->'adjust5'->v_key,'[]'::jsonb)) as old_adjustments(value)
          where old_adjustments.value->>'rid'=adjustment_rows.value->>'rid' and old_adjustments.value=adjustment_rows.value) loop
        insert into public.penyesuaian_gaji as current_adj(id,teacher_id,payroll_month,label,kind,amount,recurring,legacy_fields)
        values(v_adjustment->>'rid',substr(v_key,9),left(v_key,7),coalesce(v_adjustment->>'label',''),coalesce(v_adjustment->>'kind','Tambah'),
          coalesce(nullif(v_adjustment->>'amount','')::numeric,0),false,v_adjustment-array['rid','label','kind','amount'])
        on conflict(id) do update set teacher_id=excluded.teacher_id,payroll_month=excluded.payroll_month,label=excluded.label,
          kind=excluded.kind,amount=excluded.amount,recurring=excluded.recurring,legacy_fields=excluded.legacy_fields
        where current_adj.label is distinct from excluded.label or current_adj.kind is distinct from excluded.kind
          or current_adj.amount is distinct from excluded.amount or current_adj.payroll_month is distinct from excluded.payroll_month;
        v_updated:=v_updated+1;
      end loop;
    end loop;
  end if;

  if p_dasar->'audit5' is distinct from p_baru->'audit5' then
    delete from public.log_audit a where not exists(
      select 1 from jsonb_array_elements(coalesce(p_baru->'audit5','[]'::jsonb)) n(value) where n.value=a.source_record);
    for v_row in select n.value from jsonb_array_elements(coalesce(p_baru->'audit5','[]'::jsonb)) n(value)
      where not exists(select 1 from public.log_audit a where a.source_record=n.value) loop
      insert into public.log_audit(occurred_at,actor,action,details,source_record)
      values((v_row->>'at')::timestamptz,coalesce(v_row->>'actor',''),coalesce(v_row->>'action',''),v_row-array['at','actor','action'],v_row);
      v_inserted:=v_inserted+1;
    end loop;
  end if;

  -- Modules without a record-level mapper stay on the full atomic fallback.
  foreach v_section in array array['abs','corrections5'] loop
    if p_dasar->v_section is distinct from p_baru->v_section then raise exception using errcode='0A000',message='Delta belum tersedia untuk section '||v_section;end if;
  end loop;
  if p_dasar->'settings' is distinct from p_baru->'settings' or p_dasar->'rates' is distinct from p_baru->'rates' then update public.pengaturan_sekolah set settings=p_baru->'settings',payroll_rates=p_baru->'rates',updated_at=now() where school_id='tk-aba';v_updated:=v_updated+1;end if;
  v_payload_hash:=pg_catalog.md5(p_baru::text);
  update public.cadangan_data_sekolah d set payload=p_baru,revision=d.revision+1,updated_at=now(),updated_by=p_pelaku where d.id='tk-aba' returning d.revision into v_next_revision;
  v_result:=jsonb_build_object('inserted',v_inserted,'updated',v_updated,'deleted',v_deleted,'full_rewrite',false);
  insert into public.riwayat_migrasi_data(source_revision,source_hash,imported_by,result) values(v_next_revision,v_payload_hash,p_pelaku,jsonb_build_object('operation','relational_delta','delta',v_result)) on conflict(source_hash) do nothing;
  return query select p_baru,v_next_revision,now(),v_result;
end;
$$;

revoke all on function public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text) from public,anon,authenticated,service_role;
