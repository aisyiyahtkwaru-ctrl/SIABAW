-- Keep manual/GPS attendance restricted to today. Future/past absence records
-- may only be generated from an actual pending/approved leave of this teacher.
do $$
declare definition text; old_clause text; new_clause text;
begin
  select pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure) into definition;
  old_clause := $old$and p_dasar->'attendance5'->day_row.day_key->attendance_row.record_key is null$old$;
  new_clause := $new$and p_dasar->'attendance5'->day_row.day_key->attendance_row.record_key is null
          and not (
            attendance_row.record_value->>'status' in ('Izin','Sakit','Cuti','Dinas Sekolah')
            and coalesce(attendance_row.record_value->>'masuk','')=''
            and coalesce(attendance_row.record_value->>'pulang','')=''
            and exists (
              select 1 from public.pengajuan_izin existing_leave
              join jsonb_array_elements(coalesce(p_baru->'leaves','[]'::jsonb)) approved(value)
                on approved.value->>'rid'=existing_leave.rid
              where existing_leave.rid=attendance_row.record_value->>'leaveId'
                and existing_leave.teacher_id=split_part(attendance_row.record_key,'|',1)
                and existing_leave.status in ('Menunggu','Disetujui')
                and approved.value->>'status'='Disetujui'
                and approved.value->>'id'=existing_leave.teacher_id
                and approved.value->>'kind'=existing_leave.kind
                and approved.value->>'date'=existing_leave.start_date::text
                and approved.value->>'end'=existing_leave.end_date::text
                and coalesce(approved.value->>'unit','')=coalesce(existing_leave.unit,'')
                and existing_leave.kind=attendance_row.record_value->>'status'
                and day_row.day_key::date between existing_leave.start_date and existing_leave.end_date
                and (existing_leave.unit is null or existing_leave.unit=split_part(attendance_row.record_key,'|',2))
            )
          )$new$;
  if strpos(definition,'existing_leave.rid=attendance_row.record_value')=0 then
    if strpos(definition,old_clause)=0 then raise exception 'Attendance date guard not found'; end if;
    execute replace(definition,old_clause,new_clause);
  end if;
end $$;
