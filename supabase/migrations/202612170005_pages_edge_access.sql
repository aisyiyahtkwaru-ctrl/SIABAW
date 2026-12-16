begin;
drop policy if exists teacher_read_own_profile_photo on storage.objects;
create policy teacher_read_own_profile_photo on storage.objects for select to authenticated using (
  bucket_id='foto-guru' and name=(select case when public.current_tk_aba_role()='guru' then public.client_teacher_photo() else null end)
);
drop policy if exists admin_read_teacher_photos on storage.objects;
create policy admin_read_teacher_photos on storage.objects for select to authenticated using (
  bucket_id='foto-guru' and (select public.current_tk_aba_role()) in ('admin','kepala_sekolah')
);
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
commit;
