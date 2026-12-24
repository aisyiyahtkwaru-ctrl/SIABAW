-- Add append-only delta persistence for attendance correction history.
do $$
declare
  definition text;
  old_guard text := $old$if p_dasar->'abs' is distinct from p_baru->'abs' or p_dasar->'corrections5' is distinct from p_baru->'corrections5' then
    raise exception using errcode='0A000',message='Delta koreksi atau absensi legacy belum tersedia';
  end if;$old$;
  old_guard_legacy text := $legacy$foreach v_section in array array['abs','corrections5'] loop
    if p_dasar->v_section is distinct from p_baru->v_section then raise exception using errcode='0A000',message='Delta belum tersedia untuk section '||v_section;end if;
  end loop;$legacy$;
  abs_guard text := $abs$if p_dasar->'abs' is distinct from p_baru->'abs' then
    raise exception using errcode='0A000',message='Delta belum tersedia untuk section abs';
  end if;$abs$;
  trailing_guard text := $trailing$foreach v_section in array array['abs','corrections5'] loop if p_dasar->v_section is distinct from p_baru->v_section then raise exception using errcode='0A000',message='Delta belum tersedia untuk section '||v_section;end if;end loop;$trailing$;
  new_guard text := $new$if p_dasar->'abs' is distinct from p_baru->'abs' then
    raise exception using errcode='0A000',message='Delta belum tersedia untuk section abs';
  end if;
  if p_dasar->'corrections5' is distinct from p_baru->'corrections5' then
    -- Correction history is append-only in the application. Insert only new
    -- occurrences, preserving duplicate records when their JSON is identical.
    with numbered as (
      select item.value,row_number() over(partition by item.value order by item.position) as occurrence
      from jsonb_array_elements(coalesce(p_baru->'corrections5','[]'::jsonb)) with ordinality item(value,position)
    )
    insert into public.koreksi_absensi(teacher_id,unit,work_date,reason,before_record,corrected_record,created_at,legacy_fields,source_record)
    select item.value->>'id',item.value->>'unit',(item.value->>'date')::date,coalesce(item.value->>'reason',''),
      coalesce(item.value->'before','{}'::jsonb),coalesce(item.value->'after','{}'::jsonb),
      nullif(item.value->>'at','')::timestamptz,item.value-array['id','unit','date','reason','before','after','at'],item.value
    from numbered item
    where item.occurrence > (
      select count(*) from jsonb_array_elements(coalesce(p_dasar->'corrections5','[]'::jsonb)) old_item(value)
      where old_item.value=item.value
    );
    get diagnostics v_updated = row_count;
  end if;$new$;
begin
  select pg_catalog.pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure)
    into definition;
  if position(new_guard in definition)=0 then
    if position(old_guard in definition)>0 then definition:=replace(definition,old_guard,new_guard);
    elsif position(old_guard_legacy in definition)>0 then definition:=replace(definition,old_guard_legacy,new_guard);
    else raise exception 'Correction delta guard not found or already updated';end if;
  end if;
  if position(abs_guard in definition)=0 and position(old_guard_legacy in definition)>0 then
    definition:=replace(definition,old_guard_legacy,abs_guard);
  end if;
  if position(trailing_guard in definition)>0 then definition:=replace(definition,trailing_guard,'');end if;
  execute definition;
end;
$$;
