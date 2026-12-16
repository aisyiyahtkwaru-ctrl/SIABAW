-- Relational model for the TK ABA application.
-- This migration only creates the target schema and an explicit, repeatable
-- importer. It deliberately does not run the importer or remove school_data.

create table if not exists public.school_settings (
  school_id text primary key check (school_id = 'tk-aba'),
  settings jsonb not null check (jsonb_typeof(settings) = 'object'),
  payroll_rates jsonb not null default '{}'::jsonb check (jsonb_typeof(payroll_rates) = 'object'),
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object'),
  updated_at timestamptz not null default now()
);

create table if not exists public.school_data_migration_runs (
  id bigint generated always as identity primary key,
  source_revision bigint not null,
  source_hash text not null,
  imported_at timestamptz not null default now(),
  imported_by text not null,
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  unique (source_hash)
);

create table if not exists public.teachers (
  id text primary key,
  nik text not null default '',
  nip text not null default '',
  name text not null,
  email text not null default '',
  teacher_type text not null default '',
  status text not null default '',
  started_on text not null default '',
  address text not null default '',
  contact text not null default '',
  education text not null default '',
  certification text not null default '',
  base_salary numeric not null default 0 check (base_salary >= 0),
  allowance numeric not null default 0 check (allowance >= 0),
  leave_quota integer not null default 12 check (leave_quota >= 0),
  archived boolean not null default false,
  allocation numeric not null default 50 check (allocation between 0 and 100),
  allocation_confirmed boolean not null default false,
  history_data jsonb not null default '{}'::jsonb check (jsonb_typeof(history_data) = 'object'),
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.teacher_units (
  teacher_id text not null references public.teachers(id) on update cascade on delete cascade,
  unit text not null check (unit in ('TK', 'PAUD')),
  primary key (teacher_id, unit)
);

create table if not exists public.teacher_placements (
  teacher_id text not null references public.teachers(id) on update cascade on delete cascade,
  unit text not null check (unit in ('TK', 'PAUD')),
  placement jsonb not null check (jsonb_typeof(placement) = 'object'),
  primary key (teacher_id, unit)
);

create table if not exists public.teacher_placement_history (
  id bigint generated always as identity primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete cascade,
  effective_date date,
  effective_month text,
  history jsonb not null check (jsonb_typeof(history) = 'object'),
  unique (teacher_id, effective_date, effective_month, history)
);

create table if not exists public.teacher_shifts (
  teacher_id text not null references public.teachers(id) on update cascade on delete cascade,
  unit text not null check (unit in ('TK', 'PAUD')),
  shift jsonb not null check (jsonb_typeof(shift) = 'object'),
  primary key (teacher_id, unit)
);

create table if not exists public.teacher_salary_components (
  id text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete cascade,
  label text not null default '',
  kind text not null default '' check (kind in ('', 'Tambah', 'Potong')),
  amount numeric not null default 0 check (amount >= 0),
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object')
);

create table if not exists public.attendance_records (
  work_date date not null,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  unit text not null check (unit in ('TK', 'PAUD')),
  status text not null default 'Belum Absen',
  check_in time,
  check_out time,
  note text not null default '',
  verified boolean not null default false,
  snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(snapshot) = 'object'),
  legacy_record jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_record) = 'object'),
  source_key text not null default '',
  updated_at timestamptz not null default now(),
  primary key (work_date, teacher_id, unit)
);

create table if not exists public.attendance_corrections (
  id bigint generated always as identity primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  unit text not null check (unit in ('TK', 'PAUD')),
  work_date date not null,
  reason text not null default '',
  before_record jsonb not null default '{}'::jsonb,
  corrected_record jsonb not null default '{}'::jsonb,
  created_at timestamptz,
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.leave_requests (
  rid text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  unit text check (unit is null or unit in ('TK', 'PAUD', 'ALL')),
  kind text not null default '',
  start_date date not null,
  end_date date not null,
  note text not null default '',
  status text not null default 'Menunggu',
  decided_at timestamptz,
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object'),
  check (end_date >= start_date)
);

create table if not exists public.early_leave_requests (
  id text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  unit text not null check (unit in ('TK', 'PAUD')),
  work_date date not null,
  requested_time time not null,
  note text not null default '',
  status text not null default 'Menunggu',
  decided_at timestamptz,
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.schedules (
  rid text primary key,
  teacher_id text references public.teachers(id) on update cascade on delete set null,
  unit text check (unit is null or unit in ('TK', 'PAUD', 'Semua')),
  weekday smallint check (weekday between 0 and 6),
  start_date date,
  end_date date,
  start_time time,
  end_time time,
  schedule jsonb not null check (jsonb_typeof(schedule) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object'),
  check (end_date is null or start_date is null or end_date >= start_date)
);

create table if not exists public.piket_schedules (
  rid text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  unit text not null check (unit in ('TK', 'PAUD')),
  weekday smallint check (weekday between 1 and 6),
  work_date date,
  start_time time,
  piket jsonb not null default '{}'::jsonb check (jsonb_typeof(piket) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object'),
  check ((weekday is not null) <> (work_date is not null))
);

create table if not exists public.holidays (
  rid text primary key,
  holiday_date date not null,
  unit text not null default 'Semua' check (unit in ('TK', 'PAUD', 'Semua')),
  name text not null default '',
  holiday jsonb not null default '{}'::jsonb check (jsonb_typeof(holiday) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.payroll_records (
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  payroll_month text not null check (payroll_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  state text not null default 'draft' check (state in ('draft', 'final')),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  finalized_at timestamptz,
  paid_at date,
  payment_details jsonb,
  updated_at timestamptz not null default now(),
  primary key (teacher_id, payroll_month),
  check ((state = 'draft') or finalized_at is not null)
);

create table if not exists public.payroll_adjustments (
  id text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  payroll_month text not null check (payroll_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  label text not null default '',
  kind text not null check (kind in ('Tambah', 'Potong')),
  amount numeric not null check (amount >= 0),
  recurring boolean not null default false,
  legacy_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(legacy_fields) = 'object')
);

create table if not exists public.payroll_verifications (
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  payroll_month text not null check (payroll_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  snapshot text not null,
  verified_at timestamptz not null,
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object'),
  primary key (teacher_id, payroll_month)
);

create table if not exists public.school_documents (
  rid text primary key,
  teacher_id text references public.teachers(id) on update cascade on delete set null,
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  created_at timestamptz,
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.administrative_letters (
  rid text primary key,
  teacher_id text references public.teachers(id) on update cascade on delete set null,
  letter jsonb not null check (jsonb_typeof(letter) = 'object'),
  created_at timestamptz,
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.training_records (
  rid text primary key,
  teacher_id text references public.teachers(id) on update cascade on delete set null,
  training jsonb not null check (jsonb_typeof(training) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.contract_records (
  rid text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  contract jsonb not null check (jsonb_typeof(contract) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.performance_reviews (
  rid text primary key,
  teacher_id text not null references public.teachers(id) on update cascade on delete restrict,
  review jsonb not null check (jsonb_typeof(review) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null,
  actor text not null default '',
  action text not null default '',
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  source_record jsonb not null default '{}'::jsonb check (jsonb_typeof(source_record) = 'object')
);

create index if not exists attendance_teacher_date_idx on public.attendance_records (teacher_id, work_date desc);
create index if not exists attendance_unit_date_idx on public.attendance_records (unit, work_date desc);
create index if not exists leave_teacher_dates_idx on public.leave_requests (teacher_id, start_date, end_date);
create index if not exists schedule_teacher_idx on public.schedules (teacher_id, start_date, weekday);
create index if not exists payroll_month_idx on public.payroll_records (payroll_month, state);
create index if not exists audit_occurred_at_idx on public.audit_logs (occurred_at desc);

alter table public.school_settings enable row level security;
alter table public.school_data_migration_runs enable row level security;
alter table public.teachers enable row level security;
alter table public.teacher_units enable row level security;
alter table public.teacher_placements enable row level security;
alter table public.teacher_placement_history enable row level security;
alter table public.teacher_shifts enable row level security;
alter table public.teacher_salary_components enable row level security;
alter table public.attendance_records enable row level security;
alter table public.attendance_corrections enable row level security;
alter table public.leave_requests enable row level security;
alter table public.early_leave_requests enable row level security;
alter table public.schedules enable row level security;
alter table public.piket_schedules enable row level security;
alter table public.holidays enable row level security;
alter table public.payroll_records enable row level security;
alter table public.payroll_adjustments enable row level security;
alter table public.payroll_verifications enable row level security;
alter table public.school_documents enable row level security;
alter table public.administrative_letters enable row level security;
alter table public.training_records enable row level security;
alter table public.contract_records enable row level security;
alter table public.performance_reviews enable row level security;
alter table public.audit_logs enable row level security;

revoke all on table public.school_settings, public.teachers, public.teacher_units,
  public.teacher_placements, public.teacher_placement_history, public.teacher_shifts,
  public.teacher_salary_components, public.attendance_records, public.attendance_corrections,
  public.leave_requests, public.early_leave_requests, public.schedules, public.piket_schedules,
  public.holidays, public.payroll_records, public.payroll_adjustments, public.payroll_verifications,
  public.school_documents, public.administrative_letters, public.training_records,
  public.contract_records, public.performance_reviews, public.audit_logs, public.school_data_migration_runs
from public, anon, authenticated, service_role;

create or replace function public.import_school_data_to_relational()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  source_payload jsonb;
  source_revision bigint;
  v_source_hash text;
  entry jsonb;
  person jsonb;
  item jsonb;
  section_key text;
  object_key text;
  v_teacher_id text;
  record_id text;
  month_key text;
  v_payroll_teacher_id text;
  date_key text;
  unit_key text;
  idx integer;
  moved jsonb := '{}'::jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-import'));
  select d.payload,d.revision into source_payload,source_revision
    from public.school_data as d where d.id = 'tk-aba' for update;
  if source_payload is null then
    raise exception using errcode = '22023', message = 'Legacy school_data row is missing';
  end if;
  if source_payload->>'schema' is distinct from '5' then
    raise exception using errcode = '22023', message = 'Expected application schema 5';
  end if;
  v_source_hash := pg_catalog.md5(source_payload::text);
  if exists (select 1 from public.teachers) or exists (select 1 from public.school_settings) then
    raise exception using errcode = '55000', message = 'Relational tables are not empty; refusing duplicate import';
  end if;

  insert into public.school_settings(school_id, settings, payroll_rates, legacy_fields)
  values ('tk-aba', coalesce(source_payload->'settings','{}'::jsonb), coalesce(source_payload->'rates','{}'::jsonb),
    source_payload - array['people','settings','rates','attendance5','schedules','leaves','piket52','piketSchedules52','early55','final','paid','verified5','adjust5','documents','letters5','training5','contracts5','reviews5','holidays5','corrections5','audit5','schema']);

  for person in select value from jsonb_array_elements(coalesce(source_payload->'people','[]'::jsonb)) loop
    v_teacher_id := person->>'id';
    if v_teacher_id is null or v_teacher_id = '' then
      raise exception using errcode = '22023', message = 'Teacher is missing its legacy id';
    end if;
    insert into public.teachers(id,nik,nip,name,email,teacher_type,status,started_on,address,contact,education,certification,
      base_salary,allowance,leave_quota,archived,allocation,allocation_confirmed,history_data,legacy_fields)
    values (v_teacher_id,coalesce(person->>'nik',''),coalesce(person->>'nip',''),coalesce(person->>'nama',''),coalesce(person->>'email',''),
      coalesce(person->>'tipe',''),coalesce(person->>'status',''),coalesce(person->>'mulai',''),coalesce(person->>'alamat',''),
      coalesce(person->>'kontak',''),coalesce(person->>'pendidikan',''),coalesce(person->>'sertifikasi',''),
      coalesce(nullif(person->>'pokok','')::numeric,0),coalesce(nullif(person->>'tunjangan','')::numeric,0),
      coalesce(nullif(person->>'leaveQuota','')::integer,12),coalesce((person->>'archived')::boolean,false),
      coalesce(nullif(person->>'allocation','')::numeric,50),coalesce((person->>'allocationConfirmed')::boolean,false),
      jsonb_strip_nulls(jsonb_build_object('assignmentBaseline',person->'assignmentBaseline','assignmentTimeline',person->'assignmentTimeline','salaryBaseline',person->'salaryBaseline','salaryTimeline',person->'salaryTimeline')),
      person - array['id','nik','nip','nama','email','tipe','status','mulai','alamat','kontak','pendidikan','sertifikasi','pokok','tunjangan','leaveQuota','archived','allocation','allocationConfirmed','units','placements','placementHistory','assignmentBaseline','assignmentTimeline','salaryBaseline','salaryTimeline','shifts','components']);

    for unit_key in select jsonb_array_elements_text(coalesce(person->'units','[]'::jsonb)) loop
      insert into public.teacher_units(teacher_id,unit) values (v_teacher_id,unit_key)
      on conflict do nothing;
    end loop;
    for object_key, entry in select key,value from jsonb_each(coalesce(person->'placements','{}'::jsonb)) loop
      if object_key in ('TK','PAUD') then
        insert into public.teacher_placements(teacher_id,unit,placement) values (v_teacher_id,object_key,entry);
      end if;
    end loop;
    for entry in select value from jsonb_array_elements(coalesce(person->'placementHistory','[]'::jsonb)) loop
      insert into public.teacher_placement_history(teacher_id,effective_date,effective_month,history)
      values (v_teacher_id,nullif(entry->>'date','')::date,nullif(entry->>'month',''),entry)
      on conflict do nothing;
    end loop;
    for object_key, entry in select key,value from jsonb_each(coalesce(person->'shifts','{}'::jsonb)) loop
      if object_key in ('TK','PAUD') then
        insert into public.teacher_shifts(teacher_id,unit,shift) values (v_teacher_id,object_key,entry);
      end if;
    end loop;
    idx := 0;
    for item in select value from jsonb_array_elements(coalesce(person->'components','[]'::jsonb)) loop
      idx := idx + 1;
       record_id := coalesce(item->>'rid',v_teacher_id||'-component-'||idx::text);
      insert into public.teacher_salary_components(id,teacher_id,label,kind,amount,legacy_fields)
      values(record_id,v_teacher_id,coalesce(item->>'label',''),coalesce(item->>'kind',''),coalesce(nullif(item->>'amount','')::numeric,0),
        item - array['rid','label','kind','amount']);
    end loop;
  end loop;

  for object_key, entry in select key,value from jsonb_each(coalesce(source_payload->'attendance5','{}'::jsonb)) loop
    date_key := object_key;
    for section_key, item in select key,value from jsonb_each(entry) loop
      v_teacher_id := split_part(section_key,'|',1);
      unit_key := split_part(section_key,'|',2);
      if exists(select 1 from public.teachers where id=v_teacher_id) and unit_key in ('TK','PAUD') then
        insert into public.attendance_records(work_date,teacher_id,unit,status,check_in,check_out,note,verified,snapshot,source_key,legacy_record)
        values(date_key::date,v_teacher_id,unit_key,coalesce(item->>'status','Belum Absen'),nullif(item->>'masuk','')::time,
          nullif(item->>'pulang','')::time,coalesce(item->>'ket',''),coalesce((item->>'verified')::boolean,false),item,section_key,item)
        on conflict(work_date,teacher_id,unit) do update set snapshot=excluded.snapshot;
      end if;
    end loop;
  end loop;
  for object_key, entry in select key,value from jsonb_each(coalesce(source_payload->'abs','{}'::jsonb)) loop
    date_key := object_key;
    for section_key, item in select key,value from jsonb_each(entry) loop
      v_teacher_id := split_part(section_key,'|',1);
      if position('|' in section_key)=0 then v_teacher_id := section_key; end if;
      unit_key := case when position('|' in section_key)>0 then split_part(section_key,'|',2) else null end;
      if exists(select 1 from public.teachers where id=v_teacher_id) then
        if unit_key in ('TK','PAUD') then
          insert into public.attendance_records(work_date,teacher_id,unit,status,check_in,check_out,note,snapshot,source_key,legacy_record)
          values(date_key::date,v_teacher_id,unit_key,coalesce(item->>'status','Belum Absen'),nullif(item->>'masuk','')::time,nullif(item->>'pulang','')::time,coalesce(item->>'ket',''),item,section_key,item)
          on conflict(work_date,teacher_id,unit) do nothing;
        else
          for unit_key in select jsonb_array_elements_text(coalesce((select p->'units' from jsonb_array_elements(source_payload->'people') p where p->>'id'=v_teacher_id limit 1),'[]'::jsonb)) loop
            insert into public.attendance_records(work_date,teacher_id,unit,status,check_in,check_out,note,snapshot,source_key,legacy_record)
            values(date_key::date,v_teacher_id,unit_key,coalesce(item->>'status','Belum Absen'),nullif(item->>'masuk','')::time,nullif(item->>'pulang','')::time,coalesce(item->>'ket',''),item,section_key,item)
            on conflict(work_date,teacher_id,unit) do nothing;
          end loop;
        end if;
      end if;
    end loop;
  end loop;

  for section_key, entry in select key,value from jsonb_each(coalesce(source_payload->'verified5','{}'::jsonb)) loop
    month_key := left(section_key,7); v_teacher_id := substr(section_key,9);
    if month_key ~ '^\d{4}-(0[1-9]|1[0-2])$' and v_teacher_id <> '' and exists(select 1 from public.teachers where id=v_teacher_id) then
      insert into public.payroll_verifications(teacher_id,payroll_month,snapshot,verified_at,source_record)
      values(v_teacher_id,month_key,coalesce(entry->>'snapshot',''),coalesce(nullif(entry->>'at','')::timestamptz,now()),entry)
      on conflict do nothing;
    end if;
  end loop;

  for section_key, entry in select key,value from jsonb_each(coalesce(source_payload->'final','{}'::jsonb)) loop
    month_key := left(section_key,7); v_teacher_id := substr(section_key,9);
    if month_key ~ '^\d{4}-(0[1-9]|1[0-2])$' and v_teacher_id <> '' and exists(select 1 from public.teachers where id=v_teacher_id) then
      insert into public.payroll_records(teacher_id,payroll_month,state,snapshot,finalized_at)
      values(v_teacher_id,month_key,'final',entry,nullif(entry->>'finalized','')::timestamptz)
      on conflict(teacher_id,payroll_month) do update set snapshot=excluded.snapshot,state='final',finalized_at=excluded.finalized_at;
    end if;
  end loop;
  for section_key, entry in select key,value from jsonb_each(coalesce(source_payload->'paid','{}'::jsonb)) loop
    month_key := left(section_key,7); v_teacher_id := substr(section_key,9);
    if month_key ~ '^\d{4}-(0[1-9]|1[0-2])$' and v_teacher_id <> '' and exists(select 1 from public.teachers where id=v_teacher_id) then
      insert into public.payroll_records(teacher_id,payroll_month,state,snapshot,finalized_at,paid_at,payment_details)
      values(v_teacher_id,month_key,case when source_payload->'final' ? section_key then 'final' else 'draft' end,
        coalesce(source_payload->'final'->section_key,'{}'::jsonb),nullif(source_payload->'final'->section_key->>'finalized','')::timestamptz,
        case when jsonb_typeof(entry)='string' then nullif(entry#>>'{}','')::date else nullif(entry->>'date','')::date end,entry)
      on conflict(teacher_id,payroll_month) do update set paid_at=excluded.paid_at,payment_details=excluded.payment_details;
    end if;
  end loop;
  for section_key, entry in select key,value from jsonb_each(coalesce(source_payload->'adjust5','{}'::jsonb)) loop
    month_key := left(section_key,7); v_teacher_id := substr(section_key,9);
    if month_key ~ '^\d{4}-(0[1-9]|1[0-2])$' and v_teacher_id <> '' and exists(select 1 from public.teachers where id=v_teacher_id) then
      idx := 0;
      for item in select value from jsonb_array_elements(entry) loop
        idx := idx + 1; record_id := coalesce(item->>'rid',v_teacher_id||'-'||month_key||'-adjust-'||idx::text);
        insert into public.payroll_adjustments(id,teacher_id,payroll_month,label,kind,amount,recurring,legacy_fields)
        values(record_id,v_teacher_id,month_key,coalesce(item->>'label',''),coalesce(item->>'kind','Tambah'),coalesce(nullif(item->>'amount','')::numeric,0),false,item-array['rid','label','kind','amount']) on conflict do nothing;
      end loop;
    end if;
  end loop;

  for section_key in select unnest(array['schedules','leaves','documents','letters5','training5','contracts5','reviews5','holidays5','corrections5','piket52','early55','audit5']) loop
    entry := coalesce(source_payload->section_key,'[]'::jsonb);
    idx := 0;
    for item in select value from jsonb_array_elements(entry) loop
      idx := idx + 1;
      record_id := coalesce(item->>'rid',section_key||'-legacy-'||idx::text);
      v_teacher_id := coalesce(item->>'id',item->>'teacherId');
      if v_teacher_id is not null and not exists(select 1 from public.teachers where id=v_teacher_id) then v_teacher_id := null; end if;
      if section_key='schedules' then
        insert into public.schedules(rid,teacher_id,unit,weekday,start_date,end_date,start_time,end_time,schedule,source_record)
        values(record_id,v_teacher_id,nullif(item->>'unit',''),nullif(item->>'weekday','')::smallint,nullif(item->>'date','')::date,nullif(item->>'end','')::date,nullif(item->>'time','')::time,nullif(item->>'finish','')::time,item,item) on conflict do nothing;
      elsif section_key='leaves' then
        insert into public.leave_requests(rid,teacher_id,unit,kind,start_date,end_date,note,status,decided_at,legacy_fields,source_record)
        values(record_id,v_teacher_id,nullif(item->>'unit',''),coalesce(item->>'kind',''),(item->>'date')::date,coalesce(nullif(item->>'end','')::date,(item->>'date')::date),coalesce(item->>'note',''),coalesce(item->>'status','Menunggu'),nullif(item->>'decidedAt','')::timestamptz,item-array['rid','id','unit','kind','date','end','note','status','decidedAt'],item) on conflict do nothing;
      elsif section_key='documents' then
        insert into public.school_documents(rid,teacher_id,document,created_at,source_record) values(record_id,v_teacher_id,item,nullif(item->>'createdAt','')::timestamptz,item) on conflict do nothing;
      elsif section_key='letters5' then
        insert into public.administrative_letters(rid,teacher_id,letter,created_at,source_record) values(record_id,v_teacher_id,item,nullif(item->>'createdAt','')::timestamptz,item) on conflict do nothing;
      elsif section_key='training5' then
        insert into public.training_records(rid,teacher_id,training,source_record) values(record_id,v_teacher_id,item,item) on conflict do nothing;
      elsif section_key='contracts5' then
        if v_teacher_id is not null then insert into public.contract_records(rid,teacher_id,contract,source_record) values(record_id,v_teacher_id,item,item) on conflict do nothing; end if;
      elsif section_key='reviews5' then
        if v_teacher_id is not null then insert into public.performance_reviews(rid,teacher_id,review,source_record) values(record_id,v_teacher_id,item,item) on conflict do nothing; end if;
      elsif section_key='holidays5' then
        insert into public.holidays(rid,holiday_date,unit,name,holiday,source_record) values(record_id,(item->>'date')::date,coalesce(item->>'unit','Semua'),coalesce(item->>'name',''),item,item) on conflict do nothing;
      elsif section_key='corrections5' then
        if v_teacher_id is not null then insert into public.attendance_corrections(teacher_id,unit,work_date,reason,before_record,corrected_record,created_at,legacy_fields,source_record)
          values(v_teacher_id,coalesce(item->>'unit','TK'),(item->>'date')::date,coalesce(item->>'reason',''),coalesce(item->'before','{}'::jsonb),coalesce(item->'after','{}'::jsonb),nullif(item->>'at','')::timestamptz,item-array['id','unit','date','reason','before','after','at'],item); end if;
      elsif section_key='piket52' then
        if v_teacher_id is not null and item->>'unit' in ('TK','PAUD') then insert into public.piket_schedules(rid,teacher_id,unit,weekday,work_date,start_time,piket,source_record)
          values(record_id,v_teacher_id,item->>'unit',nullif(item->>'weekday','')::smallint,nullif(item->>'date','')::date,nullif(item->>'start','')::time,item,item) on conflict do nothing; end if;
      elsif section_key='early55' then
        if v_teacher_id is not null then insert into public.early_leave_requests(id,teacher_id,unit,work_date,requested_time,note,status,decided_at,legacy_fields,source_record)
          values(record_id,v_teacher_id,coalesce(item->>'unit','TK'),(item->>'date')::date,(item->>'time')::time,coalesce(item->>'note',''),coalesce(item->>'status','Menunggu'),nullif(item->>'decidedAt','')::timestamptz,item-array['rid','id','unit','date','time','note','status','decidedAt'],item) on conflict do nothing; end if;
      elsif section_key='audit5' then
        insert into public.audit_logs(occurred_at,actor,action,details,source_record) values((item->>'at')::timestamptz,coalesce(item->>'actor',''),coalesce(item->>'action',''),item-array['at','actor','action'],item);
      end if;
    end loop;
    moved := moved || jsonb_build_object(section_key,idx);
  end loop;

  moved := jsonb_build_object(
    'settings',1,
    'teachers',(select count(*) from public.teachers),
    'attendance',(select count(*) from public.attendance_records),
    'schedules',(select count(*) from public.schedules),
    'leave_requests',(select count(*) from public.leave_requests),
    'payroll_records',(select count(*) from public.payroll_records),
    'other_sections',moved,
    'legacy_source_preserved',true
  );
  insert into public.school_data_migration_runs(source_revision,source_hash,imported_by,result)
  values(source_revision,v_source_hash,session_user,moved);
  return moved;
end;
$$;

revoke all on function public.import_school_data_to_relational() from public, anon, authenticated, service_role;

create or replace function public.export_relational_school_data()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(s.legacy_fields,'{}'::jsonb) || jsonb_build_object(
    'schema',5,
    'settings',coalesce(s.settings,'{}'::jsonb),
    'rates',coalesce(s.payroll_rates,'{}'::jsonb),
    'people',coalesce((select jsonb_agg(
      coalesce(t.legacy_fields,'{}'::jsonb) || jsonb_build_object(
        'id',t.id,'nik',t.nik,'nip',t.nip,'nama',t.name,'email',t.email,'tipe',t.teacher_type,
        'status',t.status,'mulai',t.started_on,'alamat',t.address,'kontak',t.contact,'pendidikan',t.education,
        'sertifikasi',t.certification,'pokok',t.base_salary,'tunjangan',t.allowance,'leaveQuota',t.leave_quota,
        'archived',t.archived,'allocation',t.allocation,'allocationConfirmed',t.allocation_confirmed,
        'units',coalesce((select jsonb_agg(u.unit order by u.unit) from public.teacher_units u where u.teacher_id=t.id),'[]'::jsonb),
        'placements',coalesce((select jsonb_object_agg(p.unit,p.placement) from public.teacher_placements p where p.teacher_id=t.id),'{}'::jsonb),
        'placementHistory',coalesce((select jsonb_agg(h.history order by h.id) from public.teacher_placement_history h where h.teacher_id=t.id and h.effective_date is not null),'[]'::jsonb),
        'shifts',coalesce((select jsonb_object_agg(sh.unit,sh.shift) from public.teacher_shifts sh where sh.teacher_id=t.id),'{}'::jsonb),
         'components',coalesce((select jsonb_agg(coalesce(c.legacy_fields,'{}'::jsonb)||jsonb_build_object('rid',c.id,'label',c.label,'kind',c.kind,'amount',c.amount) order by c.id) from public.teacher_salary_components c where c.teacher_id=t.id),'[]'::jsonb)
      ) || coalesce(t.history_data,'{}'::jsonb) order by t.id
    ) from public.teachers t),'[]'::jsonb),
    'attendance5',coalesce((select jsonb_object_agg(d.day_key,d.records) from (
       select a.work_date::text as day_key,jsonb_object_agg(a.teacher_id||'|'||a.unit,coalesce(nullif(a.legacy_record,'{}'::jsonb),a.snapshot)) as records
      from public.attendance_records a group by a.work_date
    ) d),'{}'::jsonb),
    'abs',coalesce(s.legacy_fields->'abs','{}'::jsonb),
    'schedules',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.schedules x),'[]'::jsonb),
    'leaves',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.leave_requests x),'[]'::jsonb),
    'early55',coalesce((select jsonb_agg(x.source_record order by x.id) from public.early_leave_requests x),'[]'::jsonb),
    'piket52',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.piket_schedules x),'[]'::jsonb),
    'holidays5',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.holidays x),'[]'::jsonb),
    'documents',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.school_documents x),'[]'::jsonb),
    'letters5',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.administrative_letters x),'[]'::jsonb),
    'training5',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.training_records x),'[]'::jsonb),
    'contracts5',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.contract_records x),'[]'::jsonb),
    'reviews5',coalesce((select jsonb_agg(x.source_record order by x.rid) from public.performance_reviews x),'[]'::jsonb),
    'corrections5',coalesce((select jsonb_agg(x.source_record order by x.id) from public.attendance_corrections x),'[]'::jsonb),
    'audit5',coalesce((select jsonb_agg(coalesce(nullif(x.source_record,'{}'::jsonb),x.details||jsonb_build_object('at',x.occurred_at,'actor',x.actor,'action',x.action)) order by x.id) from public.audit_logs x),'[]'::jsonb),
    'final',coalesce((select jsonb_object_agg(x.payroll_month||'-'||x.teacher_id,x.snapshot) from public.payroll_records x where x.state='final'),'{}'::jsonb),
    'paid',coalesce((select jsonb_object_agg(x.payroll_month||'-'||x.teacher_id,coalesce(x.payment_details,to_jsonb(x.paid_at))) from public.payroll_records x where x.paid_at is not null),'{}'::jsonb),
    'verified5',coalesce((select jsonb_object_agg(x.payroll_month||'-'||x.teacher_id,x.source_record) from public.payroll_verifications x),'{}'::jsonb),
    'adjust5',coalesce((select jsonb_object_agg(a.payroll_month||'-'||a.teacher_id,a.items) from (
      select x.payroll_month,x.teacher_id,jsonb_agg(coalesce(x.legacy_fields,'{}'::jsonb)||jsonb_build_object('rid',x.id,'label',x.label,'kind',x.kind,'amount',x.amount) order by x.id) items
      from public.payroll_adjustments x where not x.recurring group by x.payroll_month,x.teacher_id
    ) a),'{}'::jsonb)
  ) from public.school_settings s where s.school_id='tk-aba';
$$;

revoke all on function public.export_relational_school_data() from public, anon, authenticated, service_role;

create or replace function public.save_relational_school_data(
  p_payload jsonb,
  p_expected_revision bigint,
  p_updated_by text
)
returns table(payload jsonb, revision bigint, updated_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_revision bigint;
  next_revision bigint;
  source_payload jsonb;
  person jsonb;
  item jsonb;
  section_key text;
  object_key text;
  teacher_id text;
  record_id text;
  month_key text;
  date_key text;
  unit_key text;
  idx integer;
  v_payload_hash text;
  v_payroll_teacher_id text;
begin
  if jsonb_typeof(p_payload) <> 'object' or p_payload->>'schema' is distinct from '5'
    or jsonb_typeof(p_payload->'people') <> 'array'
    or jsonb_typeof(p_payload->'settings') <> 'object'
    or jsonb_typeof(p_payload->'rates') <> 'object' then
    raise exception using errcode='22023', message='School payload must use application schema 5';
  end if;
  if exists(select 1 from public.school_data d where d.id='tk-aba' and d.payload->>'schema' is distinct from '5') then
    raise exception using errcode='55000', message='Legacy snapshot is not on schema 5';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-save'));
  select d.revision into current_revision from public.school_data d where d.id='tk-aba' for update;
  if current_revision is null then
    raise exception using errcode='55000', message='Legacy revision record is missing';
  end if;
  if p_expected_revision is distinct from current_revision then
    raise exception using errcode='40001', message='School data revision conflict';
  end if;
  if exists(select 1 from public.school_data d where d.id='tk-aba' and d.payload=p_payload) then
    return query select d.payload,d.revision,d.updated_at from public.school_data d where d.id='tk-aba';
    return;
  end if;
  if not exists(select 1 from public.school_settings s where s.school_id='tk-aba') then
    raise exception using errcode='55000', message='Relational import has not been completed';
  end if;

  -- Replace relational projection atomically; the JSON snapshot remains for rollback.
  delete from public.attendance_corrections;
  delete from public.attendance_records;
  delete from public.leave_requests;
  delete from public.early_leave_requests;
  delete from public.schedules;
  delete from public.piket_schedules;
  delete from public.holidays;
  delete from public.payroll_adjustments;
  delete from public.payroll_verifications;
  delete from public.payroll_records;
  delete from public.school_documents;
  delete from public.administrative_letters;
  delete from public.training_records;
  delete from public.contract_records;
  delete from public.performance_reviews;
  delete from public.audit_logs;
  delete from public.teacher_salary_components;
  delete from public.teacher_shifts;
  delete from public.teacher_placements;
  delete from public.teacher_units;
  delete from public.teacher_placement_history;
  delete from public.teachers;

  update public.school_settings set settings=p_payload->'settings', payroll_rates=p_payload->'rates',
    legacy_fields=p_payload-array['people','settings','rates','attendance5','schedules','leaves','piket52','piketSchedules52','early55','final','paid','verified5','adjust5','documents','letters5','training5','contracts5','reviews5','holidays5','corrections5','audit5','schema'],
    updated_at=now() where school_id='tk-aba';

  for person in select value from jsonb_array_elements(p_payload->'people') loop
    teacher_id:=person->>'id';
    if teacher_id is null or teacher_id='' then raise exception using errcode='22023',message='Teacher is missing id'; end if;
    insert into public.teachers(id,nik,nip,name,email,teacher_type,status,started_on,address,contact,education,certification,base_salary,allowance,leave_quota,archived,allocation,allocation_confirmed,history_data,legacy_fields)
    values(teacher_id,coalesce(person->>'nik',''),coalesce(person->>'nip',''),coalesce(person->>'nama',''),coalesce(person->>'email',''),coalesce(person->>'tipe',''),coalesce(person->>'status',''),coalesce(person->>'mulai',''),coalesce(person->>'alamat',''),coalesce(person->>'kontak',''),coalesce(person->>'pendidikan',''),coalesce(person->>'sertifikasi',''),coalesce(nullif(person->>'pokok','')::numeric,0),coalesce(nullif(person->>'tunjangan','')::numeric,0),coalesce(nullif(person->>'leaveQuota','')::integer,12),coalesce((person->>'archived')::boolean,false),coalesce(nullif(person->>'allocation','')::numeric,50),coalesce((person->>'allocationConfirmed')::boolean,false),jsonb_strip_nulls(jsonb_build_object('assignmentBaseline',person->'assignmentBaseline','assignmentTimeline',person->'assignmentTimeline','salaryBaseline',person->'salaryBaseline','salaryTimeline',person->'salaryTimeline')),person-array['id','nik','nip','nama','email','tipe','status','mulai','alamat','kontak','pendidikan','sertifikasi','pokok','tunjangan','leaveQuota','archived','allocation','allocationConfirmed','units','placements','placementHistory','assignmentBaseline','assignmentTimeline','salaryBaseline','salaryTimeline','shifts','components']);
     for unit_key in select unit_value from jsonb_array_elements_text(coalesce(person->'units','[]'::jsonb)) as units(unit_value) loop insert into public.teacher_units values(teacher_id,unit_key); end loop;
     for object_key,item in select placement_key,placement_value from jsonb_each(coalesce(person->'placements','{}'::jsonb)) as placements(placement_key,placement_value) loop if object_key in ('TK','PAUD') then insert into public.teacher_placements(teacher_id,unit,placement) values(teacher_id,object_key,item); end if; end loop;
     for item in select history_value from jsonb_array_elements(coalesce(person->'placementHistory','[]'::jsonb)) as histories(history_value) loop insert into public.teacher_placement_history(teacher_id,effective_date,effective_month,history) values(teacher_id,nullif(item->>'date','')::date,nullif(item->>'month',''),item); end loop;
     for object_key,item in select shift_key,shift_value from jsonb_each(coalesce(person->'shifts','{}'::jsonb)) as shifts(shift_key,shift_value) loop if object_key in ('TK','PAUD') then insert into public.teacher_shifts(teacher_id,unit,shift) values(teacher_id,object_key,item); end if; end loop;
     for item in select component_value from jsonb_array_elements(coalesce(person->'components','[]'::jsonb)) as components(component_value) loop insert into public.teacher_salary_components(id,teacher_id,label,kind,amount,legacy_fields) values(coalesce(item->>'rid',teacher_id||'-component-'||pg_catalog.md5(item::text)),teacher_id,coalesce(item->>'label',''),coalesce(item->>'kind',''),coalesce(nullif(item->>'amount','')::numeric,0),item-array['rid','label','kind','amount']); end loop;
  end loop;

  for date_key,person in select date_value,records_value from jsonb_each(coalesce(p_payload->'attendance5','{}'::jsonb)) as days(date_value,records_value) loop
    for section_key,item in select attendance_key,attendance_value from jsonb_each(person) as records(attendance_key,attendance_value) loop
      teacher_id:=split_part(section_key,'|',1);unit_key:=split_part(section_key,'|',2);
      insert into public.attendance_records(work_date,teacher_id,unit,status,check_in,check_out,note,verified,snapshot,source_key,legacy_record)
      values(date_key::date,teacher_id,unit_key,coalesce(item->>'status','Belum Absen'),nullif(item->>'masuk','')::time,nullif(item->>'pulang','')::time,coalesce(item->>'ket',''),coalesce((item->>'verified')::boolean,false),item,section_key,item);
    end loop;
  end loop;
  for item in select schedule_value from jsonb_array_elements(coalesce(p_payload->'schedules','[]'::jsonb)) as schedule_rows(schedule_value) loop
    insert into public.schedules(rid,teacher_id,unit,weekday,start_date,end_date,start_time,end_time,schedule,source_record) values(item->>'rid',nullif(item->>'id',''),nullif(item->>'unit',''),nullif(item->>'weekday','')::smallint,nullif(item->>'date','')::date,nullif(item->>'end','')::date,nullif(item->>'time','')::time,nullif(item->>'finish','')::time,item,item);
  end loop;
  for item in select leave_value from jsonb_array_elements(coalesce(p_payload->'leaves','[]'::jsonb)) as leave_rows(leave_value) loop
    insert into public.leave_requests(rid,teacher_id,unit,kind,start_date,end_date,note,status,decided_at,legacy_fields,source_record) values(item->>'rid',item->>'id',nullif(item->>'unit',''),coalesce(item->>'kind',''),(item->>'date')::date,coalesce(nullif(item->>'end','')::date,(item->>'date')::date),coalesce(item->>'note',''),coalesce(item->>'status','Menunggu'),nullif(item->>'decidedAt','')::timestamptz,item-array['rid','id','unit','kind','date','end','note','status','decidedAt'],item);
  end loop;
  for item in select piket_value from jsonb_array_elements(coalesce(p_payload->'piket52','[]'::jsonb)) as piket_rows(piket_value) loop insert into public.piket_schedules(rid,teacher_id,unit,weekday,work_date,start_time,piket,source_record) values(item->>'rid',item->>'id',item->>'unit',nullif(item->>'weekday','')::smallint,nullif(item->>'date','')::date,nullif(item->>'start','')::time,item,item); end loop;
  for item in select holiday_value from jsonb_array_elements(coalesce(p_payload->'holidays5','[]'::jsonb)) as holiday_rows(holiday_value) loop insert into public.holidays(rid,holiday_date,unit,name,holiday,source_record) values(item->>'rid',(item->>'date')::date,coalesce(item->>'unit','Semua'),coalesce(item->>'name',''),item,item); end loop;
  for item in select early_value from jsonb_array_elements(coalesce(p_payload->'early55','[]'::jsonb)) as early_rows(early_value) loop insert into public.early_leave_requests(id,teacher_id,unit,work_date,requested_time,note,status,decided_at,source_record) values(item->>'rid',item->>'id',item->>'unit',(item->>'date')::date,(item->>'time')::time,coalesce(item->>'note',''),coalesce(item->>'status','Menunggu'),nullif(item->>'decidedAt','')::timestamptz,item); end loop;
  for item in select document_value from jsonb_array_elements(coalesce(p_payload->'documents','[]'::jsonb)) as document_rows(document_value) loop insert into public.school_documents(rid,teacher_id,document,created_at,source_record) values(item->>'rid',nullif(item->>'id',''),item,nullif(item->>'createdAt','')::timestamptz,item); end loop;
  for item in select letter_value from jsonb_array_elements(coalesce(p_payload->'letters5','[]'::jsonb)) as letter_rows(letter_value) loop insert into public.administrative_letters(rid,teacher_id,letter,created_at,source_record) values(item->>'rid',nullif(item->>'id',''),item,nullif(item->>'createdAt','')::timestamptz,item); end loop;
  for section_key,item in select record_section,record_value from (select 'training5' as record_section,training_value as record_value from jsonb_array_elements(coalesce(p_payload->'training5','[]'::jsonb)) as training_rows(training_value) union all select 'contracts5',contract_value from jsonb_array_elements(coalesce(p_payload->'contracts5','[]'::jsonb)) as contract_rows(contract_value) union all select 'reviews5',review_value from jsonb_array_elements(coalesce(p_payload->'reviews5','[]'::jsonb)) as review_rows(review_value)) as records_to_save loop
    if section_key='training5' then insert into public.training_records(rid,teacher_id,training,source_record) values(item->>'rid',nullif(item->>'id',''),item,item);
    elsif section_key='contracts5' then insert into public.contract_records(rid,teacher_id,contract,source_record) values(item->>'rid',item->>'id',item,item);
    else insert into public.performance_reviews(rid,teacher_id,review,source_record) values(item->>'rid',item->>'id',item,item); end if;
  end loop;
  for item in select value from jsonb_array_elements(coalesce(p_payload->'corrections5','[]'::jsonb)) loop insert into public.attendance_corrections(teacher_id,unit,work_date,reason,before_record,corrected_record,created_at,source_record) values(item->>'id',item->>'unit',(item->>'date')::date,coalesce(item->>'reason',''),coalesce(item->'before','{}'::jsonb),coalesce(item->'after','{}'::jsonb),nullif(item->>'at','')::timestamptz,item); end loop;
  for item in select value from jsonb_array_elements(coalesce(p_payload->'audit5','[]'::jsonb)) loop insert into public.audit_logs(occurred_at,actor,action,details,source_record) values((item->>'at')::timestamptz,coalesce(item->>'actor',''),coalesce(item->>'action',''),item-array['at','actor','action'],item); end loop;
  for section_key,person in select period_key,verification_value from jsonb_each(coalesce(p_payload->'verified5','{}'::jsonb)) as verifications(period_key,verification_value) loop month_key:=left(section_key,7);v_payroll_teacher_id:=substr(section_key,9);insert into public.payroll_verifications(teacher_id,payroll_month,snapshot,verified_at,source_record) values(v_payroll_teacher_id,month_key,coalesce(person->>'snapshot',''),coalesce(nullif(person->>'at','')::timestamptz,now()),person);end loop;
  for section_key,person in select period_key,final_value from jsonb_each(coalesce(p_payload->'final','{}'::jsonb)) as finals(period_key,final_value) loop month_key:=left(section_key,7);v_payroll_teacher_id:=substr(section_key,9);insert into public.payroll_records(teacher_id,payroll_month,state,snapshot,finalized_at) values(v_payroll_teacher_id,month_key,'final',person,nullif(person->>'finalized','')::timestamptz);end loop;
  for section_key,person in select period_key,payment_value from jsonb_each(coalesce(p_payload->'paid','{}'::jsonb)) as payments(period_key,payment_value) loop month_key:=left(section_key,7);v_payroll_teacher_id:=substr(section_key,9);insert into public.payroll_records(teacher_id,payroll_month,state,snapshot,finalized_at,paid_at,payment_details) values(v_payroll_teacher_id,month_key,case when p_payload->'final' ? section_key then 'final' else 'draft' end,coalesce(p_payload->'final'->section_key,'{}'::jsonb),nullif(p_payload->'final'->section_key->>'finalized','')::timestamptz,case when jsonb_typeof(person)='string' then (person#>>'{}')::date else nullif(person->>'date','')::date end,person) on conflict on constraint payroll_records_pkey do update set paid_at=excluded.paid_at,payment_details=excluded.payment_details;end loop;
  for section_key,person in select period_key,adjustment_values from jsonb_each(coalesce(p_payload->'adjust5','{}'::jsonb)) as adjustments(period_key,adjustment_values) loop month_key:=left(section_key,7);v_payroll_teacher_id:=substr(section_key,9);for item in select adjustment_value from jsonb_array_elements(person) as adjustment_rows(adjustment_value) loop insert into public.payroll_adjustments(id,teacher_id,payroll_month,label,kind,amount,recurring,legacy_fields) values(item->>'rid',v_payroll_teacher_id,month_key,coalesce(item->>'label',''),coalesce(item->>'kind','Tambah'),coalesce(nullif(item->>'amount','')::numeric,0),false,item-array['rid','label','kind','amount']);end loop;end loop;

  v_payload_hash:=pg_catalog.md5(p_payload::text);
  update public.school_data d set payload=p_payload,revision=d.revision+1,updated_at=now(),updated_by=p_updated_by where d.id='tk-aba' returning d.revision into next_revision;
  insert into public.school_data_migration_runs(source_revision,source_hash,imported_by,result) values(next_revision,v_payload_hash,p_updated_by,jsonb_build_object('operation','relational_save')) on conflict on constraint school_data_migration_runs_source_hash_key do nothing;
  return query select p_payload,next_revision,now();
end;
$$;

revoke all on function public.save_relational_school_data(jsonb,bigint,text) from public, anon, authenticated, service_role;
