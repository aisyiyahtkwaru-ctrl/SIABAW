-- Allow authenticated teachers to request an early departure for their own account.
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
  if p_date is null or p_date <> (clock_timestamp() at time zone 'Asia/Jakarta')::date then
    raise exception using errcode='22023',message='Pengajuan pulang awal hanya dapat dibuat untuk hari ini';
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
    raise exception using errcode='22023',message='Hari ini bukan hari kerja pada unit ini';
  end if;
  if exists(select 1 from public.hari_libur h where h.holiday_date=p_date and h.unit in (p_unit,'Semua')) then
    raise exception using errcode='22023',message='Hari ini adalah hari libur';
  end if;
  if p_time <= (clock_timestamp() at time zone 'Asia/Jakarta')::time then
    raise exception using errcode='22023',message='Jam rencana pulang harus masih di masa depan';
  end if;
  if exists(select 1 from public.absensi a where a.work_date=p_date and a.teacher_id=v_teacher_id and a.unit=p_unit and (a.verified or coalesce(a.snapshot->>'pulang','')<>'')) then
    raise exception using errcode='55000',message='Absensi hari ini sudah tercatat atau terkunci';
  end if;
  if exists(select 1 from public.pengajuan_pulang_awal e where e.teacher_id=v_teacher_id and e.unit=p_unit and e.work_date=p_date and e.status<>'Ditolak') then
    raise exception using errcode='23505',message='Pengajuan pulang awal untuk unit ini sudah ada';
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

revoke all on function public.client_teacher_early_leave_request(text,date,time,text) from public,anon;
grant execute on function public.client_teacher_early_leave_request(text,date,time,text) to authenticated;
