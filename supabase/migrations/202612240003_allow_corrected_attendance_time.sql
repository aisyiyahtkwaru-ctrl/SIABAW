-- Preserve database-clock timestamps for ordinary attendance. Admins may edit
-- historical times only while the record is explicitly marked correctionPending.
do $$
declare
  definition text;
  old_expression text := $old$if coalesce(v_new->>'masuk','') is distinct from coalesce(p_dasar->'attendance5'->v_day->v_key->>'masuk','') and coalesce(v_new->>'masuk','')<>'' then v_new:=jsonb_set(v_new,'{masuk}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;if coalesce(v_new->>'pulang','') is distinct from coalesce(p_dasar->'attendance5'->v_day->v_key->>'pulang','') and coalesce(v_new->>'pulang','')<>'' then v_new:=jsonb_set(v_new,'{pulang}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;$old$;
  new_expression text := $new$if coalesce(v_new->>'masuk','') is distinct from coalesce(p_dasar->'attendance5'->v_day->v_key->>'masuk','') and coalesce(v_new->>'masuk','')<>'' and coalesce((v_new->>'correctionPending')::boolean,false) is not true then v_new:=jsonb_set(v_new,'{masuk}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;if coalesce(v_new->>'pulang','') is distinct from coalesce(p_dasar->'attendance5'->v_day->v_key->>'pulang','') and coalesce(v_new->>'pulang','')<>'' and coalesce((v_new->>'correctionPending')::boolean,false) is not true then v_new:=jsonb_set(v_new,'{pulang}',to_jsonb(to_char(pg_catalog.clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI')),true);end if;$new$;
begin
  select pg_catalog.pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure)
    into definition;
  if position(new_expression in definition)=0 then
    if position(old_expression in definition)=0 then
      raise exception 'Attendance timestamp guard not found or already changed';
    end if;
    execute replace(definition,old_expression,new_expression);
  end if;
end;
$$;
