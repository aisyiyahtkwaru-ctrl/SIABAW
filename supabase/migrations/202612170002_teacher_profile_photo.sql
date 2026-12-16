begin;

create or replace function public.client_teacher_photo()
returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  teacher_id text := public.current_tk_aba_teacher_id();
  photo text;
begin
  if teacher_id is null then
    raise exception using errcode='42501',message='Akses guru diperlukan';
  end if;
  select g.legacy_fields->>'photo' into photo from public.guru g where g.id=teacher_id;
  if photo ~ '^/api/teacher-photos/[A-Za-z0-9_-]+/[a-f0-9]{64}\.(jpeg|png|webp)$'
    and split_part(photo,'/',4)=teacher_id then
    return substr(photo,length('/api/teacher-photos/')+1);
  end if;
  return null;
end $$;
revoke all on function public.client_teacher_photo() from public,anon;
grant execute on function public.client_teacher_photo() to authenticated;

-- The private bucket remains private. Teachers may sign/read only the photo
-- currently assigned to their own profile, never other teachers' objects.
drop policy if exists teacher_read_own_profile_photo on storage.objects;
create policy teacher_read_own_profile_photo on storage.objects for select
to authenticated using (
  bucket_id='foto-guru' and name=(select public.client_teacher_photo())
);

commit;
