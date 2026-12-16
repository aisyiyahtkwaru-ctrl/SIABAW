alter table public.attendance_records
  add column if not exists legacy_record jsonb not null default '{}'::jsonb;
alter table public.attendance_records
  add constraint attendance_legacy_record_object check (jsonb_typeof(legacy_record) = 'object') not valid;
alter table public.attendance_records validate constraint attendance_legacy_record_object;

alter table public.teachers
  add column if not exists history_data jsonb not null default '{}'::jsonb;
alter table public.teachers
  add constraint teachers_history_data_object check (jsonb_typeof(history_data) = 'object') not valid;
alter table public.teachers validate constraint teachers_history_data_object;

alter table public.leave_requests
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.early_leave_requests
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.schedules
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.piket_schedules
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.holidays
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.payroll_verifications
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.school_documents
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.administrative_letters
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.training_records
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.contract_records
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.performance_reviews
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.attendance_corrections
  add column if not exists source_record jsonb not null default '{}'::jsonb;
alter table public.audit_logs
  add column if not exists source_record jsonb not null default '{}'::jsonb;
