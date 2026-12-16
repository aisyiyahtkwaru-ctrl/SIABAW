-- Reject new attendance keys unless they use the school's current database date.
-- Existing keys remain editable for corrections and historical cleanup.
do $$
declare
  definition text;
  old_clause text := $old$if p_dasar->'attendance5' is distinct from p_baru->'attendance5' then$old$;
  new_clause text := $new$if p_dasar->'attendance5' is distinct from p_baru->'attendance5' then
      if exists(
        select 1
        from jsonb_each(coalesce(p_baru->'attendance5','{}'::jsonb)) day_row(day_key,records)
        cross join lateral jsonb_each(day_row.records) attendance_row(record_key,record_value)
        where day_row.day_key::date <> (pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta')::date
          and p_dasar->'attendance5'->day_row.day_key->attendance_row.record_key is null
      ) then
        raise exception using errcode='22023',message='Absensi baru hanya dapat dicatat pada tanggal hari ini menurut jam Supabase (Asia/Jakarta)';
      end if;$new$;
begin
  select pg_catalog.pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure)
    into definition;
  if position(new_clause in definition) = 0 then
    if position(old_clause in definition) = 0 then
      raise exception 'Tidak dapat menemukan blok attendance5 pada RPC delta';
    end if;
    definition := replace(definition,old_clause,new_clause);
    execute definition;
  end if;
end;
$$;
