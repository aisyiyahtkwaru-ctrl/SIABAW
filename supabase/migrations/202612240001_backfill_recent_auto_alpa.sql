-- Permit verified automatic Alpa records to be backfilled for recent past workdays.
-- Manual attendance for past dates remains rejected by the existing database guard.
do $$
declare
  definition text;
  old_clause text := $old$where day_row.day_key::date <> (pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta')::date
          and p_dasar->'attendance5'->day_row.day_key->attendance_row.record_key is null$old$;
  new_clause text := $new$where day_row.day_key::date <> (pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta')::date
          and p_dasar->'attendance5'->day_row.day_key->attendance_row.record_key is null
          and not (
            day_row.day_key::date < (pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta')::date
            and attendance_row.record_value->>'status'='Alpa'
            and coalesce((attendance_row.record_value->>'verified')::boolean,false)
            and attendance_row.record_value->>'verifiedBy'='system'
            and coalesce(attendance_row.record_value->>'masuk','')=''
            and coalesce(attendance_row.record_value->>'pulang','')=''
            and coalesce((attendance_row.record_value->>'correctionPending')::boolean,false)=false
          )$new$;
begin
  select pg_catalog.pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure)
    into definition;
  if position(new_clause in definition)=0 then
    if position(old_clause in definition)=0 then
      raise exception 'Attendance date guard not found or already changed';
    end if;
    execute replace(definition,old_clause,new_clause);
  end if;
end;
$$;
