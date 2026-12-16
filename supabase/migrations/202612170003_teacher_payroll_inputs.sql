begin;
-- Preserve the audited teacher-only filter while adding the schedule inputs
-- required to calculate the same deductions as the administration dashboard.
do $$
declare definition text;
begin
  select pg_get_functiondef('public.client_teacher_data()'::regprocedure) into definition;
  if strpos(definition,'''holidays5'',')=0 then
    definition := replace(definition,
      '''shifts'', v_teacher->''shifts''',
      '''shifts'', v_teacher->''shifts'', ''mulai'', v_teacher->''mulai'', ''archivedAt'', v_teacher->''archivedAt''');
    definition := replace(definition,
      '''policies55'', v_payload->''policies55'',',
      '''policies55'', v_payload->''policies55'', ''holidays5'', coalesce((select jsonb_agg(h) from jsonb_array_elements(coalesce(v_payload->''holidays5'',''[]''::jsonb)) h where h->>''unit'' in (''Semua'',''TK'',''PAUD'') or h->>''all''=''true''),''[]''::jsonb),');
    if strpos(definition,'''holidays5'',')=0 or strpos(definition,'''archivedAt'',')=0 then
      raise exception 'Teacher payload structure changed; payroll input migration was not applied';
    end if;
    execute definition;
  end if;
end $$;
commit;
