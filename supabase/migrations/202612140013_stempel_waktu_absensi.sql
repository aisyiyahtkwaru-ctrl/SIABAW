-- Stamp changed check-in/check-out values from the database clock. Existing
-- records remain editable through the normal correction workflow.
do $$
declare
  definition text;
  old_expression text := $old$v_teacher_id:=split_part(v_key,'|',1);v_unit:=split_part(v_key,'|',2);if p_dasar->'attendance5'->v_day->v_key is null and coalesce(v_new->>'masuk','')<>'' then v_new:=jsonb_set(v_new,'{masuk}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;insert into public.absensi$old$;
  new_expression text := $new$v_teacher_id:=split_part(v_key,'|',1);v_unit:=split_part(v_key,'|',2);if coalesce(v_new->>'masuk','') is distinct from coalesce(p_dasar->'attendance5'->v_day->v_key->>'masuk','') and coalesce(v_new->>'masuk','')<>'' then v_new:=jsonb_set(v_new,'{masuk}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;if coalesce(v_new->>'pulang','') is distinct from coalesce(p_dasar->'attendance5'->v_day->v_key->>'pulang','') and coalesce(v_new->>'pulang','')<>'' then v_new:=jsonb_set(v_new,'{pulang}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;insert into public.absensi$new$;
begin
  select pg_catalog.pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure)
    into definition;
  if position(new_expression in definition) = 0 then
    if position(old_expression in definition) = 0 then
      raise exception 'Tidak dapat menemukan blok record absensi pada RPC delta';
    end if;
    definition := replace(definition,old_expression,new_expression);
    execute definition;
  end if;
end;
$$;
