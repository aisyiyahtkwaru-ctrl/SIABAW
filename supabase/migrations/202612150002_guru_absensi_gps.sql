-- Direct teacher attendance and leave requests through Supabase Auth.
-- Teachers can only write their own GPS-validated attendance and pending leave requests.

create or replace function public.client_teacher_attendance_action(
  p_action text,
  p_unit text,
  p_location jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id text := public.current_tk_aba_teacher_id();
  v_payload jsonb;
  v_teacher jsonb;
  v_settings jsonb;
  v_unit_settings jsonb;
  v_gps jsonb;
  v_shift jsonb;
  v_piket jsonb;
  v_clock timestamptz := clock_timestamp();
  v_school_date date := (clock_timestamp() at time zone 'Asia/Jakarta')::date;
  v_local_time time := (clock_timestamp() at time zone 'Asia/Jakarta')::time;
  v_lat double precision;
  v_lon double precision;
  v_accuracy double precision;
  v_captured timestamptz;
  v_distance double precision;
  v_radius double precision;
  v_current jsonb;
  v_record jsonb;
  v_status text;
  v_start time;
  v_end time;
  v_grace integer;
  v_day integer;
  v_school_weekday integer;
begin
  if v_teacher_id is null then
    raise exception using errcode='42501', message='Akun guru belum aktif atau password awal belum diganti';
  end if;
  if p_action not in ('check-in','check-out') or p_unit not in ('TK','PAUD') then
    raise exception using errcode='22023', message='Aksi atau unit absensi tidak valid';
  end if;
  if jsonb_typeof(p_location) <> 'object' then
    raise exception using errcode='22023', message='Data GPS diperlukan';
  end if;

  v_lat := (p_location->>'latitude')::double precision;
  v_lon := (p_location->>'longitude')::double precision;
  v_accuracy := (p_location->>'accuracy')::double precision;
  v_captured := (p_location->>'capturedAt')::timestamptz;
  if v_lat is null or v_lon is null or v_accuracy is null or v_lat not between -90 and 90 or v_lon not between -180 and 180 or v_accuracy <= 0 then
    raise exception using errcode='22023', message='Koordinat atau akurasi GPS tidak valid';
  end if;
  if coalesce((p_location->>'isMock')::boolean,false) then
    raise exception using errcode='22023', message='Lokasi simulasi tidak diterima';
  end if;
  if v_captured is null or extract(epoch from (v_clock-v_captured)) not between -10 and 300 then
    raise exception using errcode='22023', message='Lokasi GPS kedaluwarsa; ambil lokasi terbaru';
  end if;

  -- Serialize with the admin sync RPC so the snapshot revision cannot race or be overwritten.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-save'));
  v_payload := public.export_relational_school_data();
  select person into v_teacher
  from jsonb_array_elements(v_payload->'people') as people(person)
  where person->>'id'=v_teacher_id;
  if v_teacher is null or v_teacher->>'status' <> 'Aktif' or coalesce((v_teacher->>'archived')::boolean,true) then
    raise exception using errcode='42501', message='Akun guru tidak aktif';
  end if;
  if not coalesce(v_teacher->'units','[]'::jsonb) ? p_unit then
    raise exception using errcode='42501', message='Guru tidak ditugaskan pada unit tersebut';
  end if;
  if exists (
    select 1 from public.hari_libur h
    where h.holiday_date=v_school_date and h.unit in (p_unit,'Semua')
  ) then
    raise exception using errcode='22023', message='Hari ini libur pada unit ini';
  end if;

  v_settings := v_payload->'settings';
  v_unit_settings := v_settings->p_unit;
  v_gps := v_settings->'gps'->p_unit;
  if coalesce((v_gps->>'enabled')::boolean,false) is not true then
    raise exception using errcode='42501', message='GPS absensi unit ini belum diaktifkan sekolah';
  end if;
  if v_accuracy > coalesce((v_gps->>'maxAccuracyMeters')::double precision,50) then
    raise exception using errcode='22023', message='Akurasi GPS belum cukup';
  end if;
  if extract(epoch from (v_clock-v_captured)) > coalesce((v_gps->>'maxAgeSeconds')::integer,60) then
    raise exception using errcode='22023', message='Lokasi GPS kedaluwarsa; ambil lokasi terbaru';
  end if;
  v_radius := coalesce((v_gps->>'radiusMeters')::double precision,100);
  v_distance := 2*6371000*asin(sqrt(
    power(sin(radians(v_lat-(v_gps->>'latitude')::double precision)/2),2)+
    cos(radians((v_gps->>'latitude')::double precision))*cos(radians(v_lat))*
    power(sin(radians(v_lon-(v_gps->>'longitude')::double precision)/2),2)
  ));
  if v_distance > v_radius then
    raise exception using errcode='22023', message='Lokasi berada di luar radius sekolah';
  end if;

  v_shift := coalesce(v_teacher->'shifts'->p_unit, v_unit_settings);
  if coalesce(v_shift->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or coalesce(v_shift->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception using errcode='55000', message='Jam kerja unit belum lengkap di pengaturan sekolah';
  end if;
  v_start := (v_shift->>'start')::time;
  v_end := (v_shift->>'end')::time;
  v_grace := coalesce((v_shift->>'grace')::integer,0);
  v_day := extract(dow from v_school_date)::integer;
  if jsonb_typeof(v_shift->'days')='array' and not (v_shift->'days' @> to_jsonb(v_day)) then
    raise exception using errcode='22023', message='Hari ini bukan hari kerja pada unit ini';
  end if;
  v_school_weekday := case when v_day=0 then 7 else v_day end;
  select item into v_piket
  from jsonb_array_elements(coalesce(v_payload->'piket52','[]'::jsonb)) as piket(item)
  where item->>'id'=v_teacher_id and item->>'unit'=p_unit and (item->>'weekday')::integer=v_day
  limit 1;
  if v_piket is not null and coalesce(v_piket->>'start','') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    v_start := (v_piket->>'start')::time;
  end if;

  select a.snapshot into v_current from public.absensi a
    where a.work_date=v_school_date and a.teacher_id=v_teacher_id and a.unit=p_unit for update;
  if p_action='check-in' then
    if exists(
      select 1 from public.absensi a
      where a.work_date=v_school_date and a.teacher_id=v_teacher_id
        and coalesce(a.snapshot->>'masuk','')<>''
    ) then
      raise exception using errcode='23505', message='Check-in hari ini sudah tercatat untuk penugasan Anda';
    end if;
    if v_current is not null and coalesce(v_current->>'masuk','') <> '' then
      raise exception using errcode='23505', message='Check-in hari ini sudah tercatat';
    end if;
    v_status := case when v_local_time > v_start + make_interval(mins=>v_grace) then 'Terlambat' else 'Hadir' end;
    v_record := coalesce(v_current,'{}'::jsonb) || jsonb_build_object(
      'status',v_status,'masuk',to_char(v_local_time,'HH24:MI'),'pulang','',
      'verified',false,'source','mobile-gps','gpsMasuk',jsonb_build_object('latitude',v_lat,'longitude',v_lon,'accuracy',v_accuracy,'distanceMeters',round(v_distance::numeric,1),'unit',p_unit,'capturedAt',v_captured),
      'shiftSnapshot',jsonb_build_object('start',v_start,'end',v_end,'grace',v_grace,'days',coalesce(v_shift->'days','[]'::jsonb),'piket',v_piket is not null)
    );
  else
    if v_current is null or coalesce(v_current->>'masuk','')='' then
      raise exception using errcode='P0002', message='Check-in belum tercatat';
    end if;
    if coalesce(v_current->>'pulang','') <> '' then
      raise exception using errcode='23505', message='Check-out hari ini sudah tercatat';
    end if;
    if v_local_time < v_end and not exists(
      select 1 from public.pengajuan_pulang_awal e
      where e.teacher_id=v_teacher_id and e.unit=p_unit and e.work_date=v_school_date and e.status='Disetujui'
        and v_local_time >= e.requested_time
    ) then
      raise exception using errcode='42501', message='Check-out sebelum jam pulang memerlukan izin yang disetujui';
    end if;
    v_record := v_current || jsonb_build_object(
      'pulang',to_char(v_local_time,'HH24:MI'),
      'gpsPulang',jsonb_build_object('latitude',v_lat,'longitude',v_lon,'accuracy',v_accuracy,'distanceMeters',round(v_distance::numeric,1),'unit',p_unit,'capturedAt',v_captured)
    );
  end if;

  insert into public.absensi(work_date,teacher_id,unit,status,check_in,check_out,note,verified,snapshot,legacy_record,source_key,updated_at)
  values(v_school_date,v_teacher_id,p_unit,coalesce(v_record->>'status','Hadir'),nullif(v_record->>'masuk','')::time,nullif(v_record->>'pulang','')::time,coalesce(v_record->>'ket',''),false,v_record,v_record,v_teacher_id||'|'||p_unit,now())
  on conflict(work_date,teacher_id,unit) do update set status=excluded.status,check_in=excluded.check_in,check_out=excluded.check_out,snapshot=excluded.snapshot,legacy_record=excluded.legacy_record,updated_at=now();

  update public.cadangan_data_sekolah b
  set payload=jsonb_set(
        b.payload,
        array['attendance5',v_school_date::text,pg_catalog.concat(v_teacher_id,'|',p_unit)],
        v_record,
        true
      ),
      revision=b.revision+1,
      updated_at=now()
  where b.id='tk-aba';

  return jsonb_build_object('date',v_school_date,'unit',p_unit,'action',p_action,'status',v_record->>'status','checkIn',v_record->>'masuk','checkOut',nullif(v_record->>'pulang',''),'serverTime',to_char(v_local_time,'HH24:MI'),'distanceMeters',round(v_distance::numeric,1));
end;
$$;

create or replace function public.client_teacher_leave_request(
  p_kind text, p_unit text, p_start_date date, p_end_date date, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id text := public.current_tk_aba_teacher_id();
  v_teacher jsonb;
  v_id text := 'lv-'||replace(pg_catalog.gen_random_uuid()::text,'-','');
begin
  if v_teacher_id is null then raise exception using errcode='42501',message='Akun guru belum siap'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-save'));
  if p_kind not in ('Izin','Sakit','Cuti','Dinas Sekolah') then raise exception using errcode='22023',message='Jenis izin tidak valid'; end if;
  if p_unit not in ('TK','PAUD','ALL') then raise exception using errcode='22023',message='Unit tidak valid'; end if;
  if p_start_date is null or p_end_date is null or p_end_date<p_start_date or p_start_date < (clock_timestamp() at time zone 'Asia/Jakarta')::date then
    raise exception using errcode='22023',message='Tanggal izin tidak valid';
  end if;
  if length(trim(coalesce(p_note,'')))<3 or length(p_note)>500 then raise exception using errcode='22023',message='Alasan izin wajib diisi (3–500 karakter)'; end if;
  select person into v_teacher
  from jsonb_array_elements((public.export_relational_school_data())->'people') as people(person)
  where person->>'id'=v_teacher_id;
  if v_teacher is null or v_teacher->>'status'<>'Aktif' then raise exception using errcode='42501',message='Guru tidak aktif'; end if;
  if p_unit<>'ALL' and not coalesce(v_teacher->'units','[]'::jsonb) ? p_unit then raise exception using errcode='42501',message='Guru tidak ditugaskan pada unit tersebut'; end if;
  if p_kind='Cuti' then
    if coalesce((v_teacher->>'leaveQuota')::integer,0) <= 0 then
      raise exception using errcode='22023',message='Kuota cuti tidak tersedia; hubungi sekolah';
    end if;
    if exists(select 1 from public.pengajuan_izin l where l.teacher_id=v_teacher_id and l.kind='Cuti' and l.status='Menunggu' and daterange(l.start_date,l.end_date,'[]') && daterange(p_start_date,p_end_date,'[]')) then
      raise exception using errcode='23505',message='Ada permohonan cuti pada tanggal yang bertumpang tindih';
    end if;
  end if;
  insert into public.pengajuan_izin(rid,teacher_id,unit,kind,start_date,end_date,note,status,decided_at,legacy_fields,source_record)
  values(v_id,v_teacher_id,case when p_unit='ALL' then null else p_unit end,p_kind,p_start_date,p_end_date,trim(p_note),'Menunggu',null,'{}'::jsonb,jsonb_build_object('rid',v_id,'id',v_teacher_id,'unit',case when p_unit='ALL' then null else p_unit end,'kind',p_kind,'date',p_start_date,'end',p_end_date,'note',trim(p_note),'status','Menunggu'));
  update public.cadangan_data_sekolah b
  set payload=jsonb_set(
        b.payload,
        '{leaves}',
        coalesce(b.payload->'leaves','[]'::jsonb)||jsonb_build_array(jsonb_build_object('rid',v_id,'id',v_teacher_id,'unit',case when p_unit='ALL' then null else p_unit end,'kind',p_kind,'date',p_start_date,'end',p_end_date,'note',trim(p_note),'status','Menunggu')),
        true
      ),
      revision=b.revision+1,
      updated_at=now()
  where b.id='tk-aba';
  return jsonb_build_object('rid',v_id,'kind',p_kind,'unit',p_unit,'date',p_start_date,'end',p_end_date,'note',trim(p_note),'status','Menunggu');
end;
$$;

create or replace function public.client_teacher_early_leave_request(
  p_unit text, p_date date, p_time time, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id text := public.current_tk_aba_teacher_id();
  v_payload jsonb;
  v_teacher jsonb;
  v_shift jsonb;
  v_id text := 'el-'||replace(pg_catalog.gen_random_uuid()::text,'-','');
  v_day integer;
begin
  if v_teacher_id is null then raise exception using errcode='42501',message='Akun guru belum siap'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-save'));
  if p_unit not in ('TK','PAUD') then raise exception using errcode='22023',message='Unit tidak valid'; end if;
  if p_date is null or p_date < (clock_timestamp() at time zone 'Asia/Jakarta')::date or p_date > (clock_timestamp() at time zone 'Asia/Jakarta')::date then
    raise exception using errcode='22023',message='Tanggal pulang awal tidak valid';
  end if;
  if p_time is null then raise exception using errcode='22023',message='Jam rencana pulang wajib diisi'; end if;
  if length(trim(coalesce(p_note,'')))<3 or length(p_note)>500 then raise exception using errcode='22023',message='Alasan wajib diisi (3–500 karakter)'; end if;

  v_payload := public.export_relational_school_data();
  select person into v_teacher
    from jsonb_array_elements(v_payload->'people') as people(person)
    where person->>'id'=v_teacher_id;
  if v_teacher is null or v_teacher->>'status'<>'Aktif' then raise exception using errcode='42501',message='Guru tidak aktif'; end if;
  if not coalesce(v_teacher->'units','[]'::jsonb) ? p_unit then raise exception using errcode='42501',message='Guru tidak ditugaskan pada unit tersebut'; end if;

  v_shift := coalesce(v_teacher->'shifts'->p_unit, v_payload->'settings'->p_unit);
  if coalesce(v_shift->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or coalesce(v_shift->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception using errcode='55000',message='Jam kerja unit belum lengkap di pengaturan sekolah';
  end if;
  if p_time <= (v_shift->>'start')::time or p_time >= (v_shift->>'end')::time then
    raise exception using errcode='22023',message='Jam rencana pulang harus setelah jam masuk dan sebelum jam pulang normal';
  end if;
  v_day := extract(dow from p_date)::integer;
  if jsonb_typeof(v_shift->'days')='array' and not (v_shift->'days' @> to_jsonb(v_day)) then
    raise exception using errcode='22023',message='Tanggal tersebut bukan hari kerja pada unit ini';
  end if;
  if exists(select 1 from public.hari_libur h where h.holiday_date=p_date and h.unit in (p_unit,'Semua')) then
    raise exception using errcode='22023',message='Tanggal tersebut adalah hari libur';
  end if;
  if exists(select 1 from public.absensi a where a.work_date=p_date and a.teacher_id=v_teacher_id and a.unit=p_unit and (a.verified or coalesce(a.snapshot->>'pulang','')<>'')) then
    raise exception using errcode='55000',message='Absensi pada tanggal tersebut sudah tercatat atau terkunci';
  end if;
  if exists(select 1 from public.pengajuan_pulang_awal e where e.teacher_id=v_teacher_id and e.unit=p_unit and e.work_date=p_date and e.status<>'Ditolak') then
    raise exception using errcode='23505',message='Pengajuan pulang awal untuk unit dan tanggal ini sudah ada';
  end if;
  if p_date=(clock_timestamp() at time zone 'Asia/Jakarta')::date and (clock_timestamp() at time zone 'Asia/Jakarta')::time >= p_time then
    raise exception using errcode='22023',message='Jam rencana pulang harus masih di masa depan';
  end if;

  insert into public.pengajuan_pulang_awal(id,teacher_id,unit,work_date,requested_time,note,status,decided_at,source_record)
  values(v_id,v_teacher_id,p_unit,p_date,p_time,trim(p_note),'Menunggu',null,
    jsonb_build_object('rid',v_id,'id',v_teacher_id,'unit',p_unit,'date',p_date,'time',to_char(p_time,'HH24:MI'),'note',trim(p_note),'status','Menunggu'));

  update public.cadangan_data_sekolah b
  set payload=jsonb_set(b.payload,'{early55}',coalesce(b.payload->'early55','[]'::jsonb)||jsonb_build_array(
      jsonb_build_object('rid',v_id,'id',v_teacher_id,'unit',p_unit,'date',p_date,'time',to_char(p_time,'HH24:MI'),'note',trim(p_note),'status','Menunggu')
    ),true), revision=b.revision+1, updated_at=now()
  where b.id='tk-aba';

  return jsonb_build_object('rid',v_id,'kind','Pulang awal','unit',p_unit,'date',p_date,'time',to_char(p_time,'HH24:MI'),'note',trim(p_note),'status','Menunggu');
end;
$$;

revoke all on function public.client_teacher_attendance_action(text,text,jsonb) from public,anon;
revoke all on function public.client_teacher_leave_request(text,text,date,date,text) from public,anon;
revoke all on function public.client_teacher_early_leave_request(text,date,time,text) from public,anon;
grant execute on function public.client_teacher_attendance_action(text,text,jsonb) to authenticated;
grant execute on function public.client_teacher_leave_request(text,text,date,date,text) to authenticated;
grant execute on function public.client_teacher_early_leave_request(text,date,time,text) to authenticated;
