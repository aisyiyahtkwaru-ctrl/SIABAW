-- Preserve all legacy placement-history entries, including entries that only
-- contain an `at` timestamp and therefore do not have an effective_date.
do $$
declare
  definition text;
begin
  select pg_catalog.pg_get_functiondef('public.export_relational_school_data()'::regprocedure)
    into definition;
  definition := replace(definition,
    ' where h.teacher_id=t.id and h.effective_date is not null',
    ' where h.teacher_id=t.id');
  execute definition;
end;
$$;

-- Refresh the safe record-delta function with per-child upserts. Editing a
-- teacher name must not delete/recreate unchanged unit, placement, shift or
-- recurring-salary rows.
do $$
declare
  definition text;
begin
  select pg_catalog.pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure)
    into definition;
  definition := replace(definition,
    'delete from public.unit_guru u where u.teacher_id=v_teacher_id;',
    'delete from public.unit_guru u where u.teacher_id=v_teacher_id and not exists(select 1 from jsonb_array_elements_text(coalesce(v_new->''units'',''[]''::jsonb)) x(value) where x.value=u.unit);');
  definition := replace(definition,
    'insert into public.unit_guru(teacher_id,unit) values(v_teacher_id,v_unit);',
    'insert into public.unit_guru(teacher_id,unit) values(v_teacher_id,v_unit) on conflict(teacher_id,unit) do nothing;');
  definition := replace(definition,
    'delete from public.penempatan_guru pl where pl.teacher_id=v_teacher_id;',
    'delete from public.penempatan_guru pl where pl.teacher_id=v_teacher_id and not (coalesce(v_new->''placements'',''{}''::jsonb) ? pl.unit);');
  definition := replace(definition,
    'if v_key in (''TK'',''PAUD'') then insert into public.penempatan_guru(teacher_id,unit,placement) values(v_teacher_id,v_key,v_row); end if;',
    'if v_key in (''TK'',''PAUD'') then insert into public.penempatan_guru as current_row(teacher_id,unit,placement) values(v_teacher_id,v_key,v_row) on conflict(teacher_id,unit) do update set placement=excluded.placement where current_row.placement is distinct from excluded.placement; end if;');
  definition := replace(definition,
    'delete from public.shift_guru sh where sh.teacher_id=v_teacher_id;',
    'delete from public.shift_guru sh where sh.teacher_id=v_teacher_id and not (coalesce(v_new->''shifts'',''{}''::jsonb) ? sh.unit);');
  definition := replace(definition,
    'if v_key in (''TK'',''PAUD'') then insert into public.shift_guru(teacher_id,unit,shift) values(v_teacher_id,v_key,v_row); end if;',
    'if v_key in (''TK'',''PAUD'') then insert into public.shift_guru as current_row(teacher_id,unit,shift) values(v_teacher_id,v_key,v_row) on conflict(teacher_id,unit) do update set shift=excluded.shift where current_row.shift is distinct from excluded.shift; end if;');
  definition := replace(definition,
    'delete from public.komponen_gaji_guru c where c.teacher_id=v_teacher_id;',
    'delete from public.komponen_gaji_guru c where c.teacher_id=v_teacher_id and not exists(select 1 from jsonb_array_elements(coalesce(v_new->''components'',''[]''::jsonb)) x(value) where coalesce(x.value->>''rid'',v_teacher_id||''-komponen-''||pg_catalog.md5(x.value::text))=c.id);');
  definition := replace(definition,
    'insert into public.komponen_gaji_guru(id,teacher_id,label,kind,amount,legacy_fields)',
    'insert into public.komponen_gaji_guru as current_row(id,teacher_id,label,kind,amount,legacy_fields)');
  definition := replace(definition,
    'v_row-array[''rid'',''label'',''kind'',''amount'']);',
    'v_row-array[''rid'',''label'',''kind'',''amount'']) on conflict(id) do update set label=excluded.label,kind=excluded.kind,amount=excluded.amount,legacy_fields=excluded.legacy_fields where current_row.label is distinct from excluded.label or current_row.kind is distinct from excluded.kind or current_row.amount is distinct from excluded.amount or current_row.legacy_fields is distinct from excluded.legacy_fields;');
  execute definition;
end;
$$;
