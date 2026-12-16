-- Recreate public data functions with Indonesian physical table names.
-- This is safe to reapply and does not move or delete application data.
create or replace function public.import_school_data_to_relational()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  sumber jsonb;
  entri jsonb;
  orang jsonb;
  item jsonb;
  bagian text;
  section_key text;
  kunci_objek text;
  id_guru text;
  id_record text;
  bulan text;
  tanggal text;
  unit_guru text;
  idx integer;
  hasil jsonb := '{}'::jsonb;
  revisi_sumber bigint;
  hash_sumber text;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tk-aba-relational-import'));
  select d.payload,d.revision into sumber,revisi_sumber
    from public.cadangan_data_sekolah d where d.id='tk-aba' for update;
  if sumber is null then raise exception using errcode='22023',message='Snapshot cadangan_data_sekolah tidak ditemukan'; end if;
  if sumber->>'schema' is distinct from '5' then raise exception using errcode='22023',message='Payload sumber harus memakai schema 5'; end if;
  if exists(select 1 from public.guru) or exists(select 1 from public.pengaturan_sekolah) then
    raise exception using errcode='55000',message='Tabel relasional sudah berisi data; import dibatalkan';
  end if;

  insert into public.pengaturan_sekolah(school_id,settings,payroll_rates,legacy_fields)
  values('tk-aba',coalesce(sumber->'settings','{}'::jsonb),coalesce(sumber->'rates','{}'::jsonb),
    sumber-array['people','settings','rates','attendance5','schedules','leaves','piket52','piketSchedules52','early55','final','paid','verified5','adjust5','documents','letters5','training5','contracts5','reviews5','holidays5','corrections5','audit5','schema']);

  for orang in select nilai from jsonb_array_elements(coalesce(sumber->'people','[]'::jsonb)) as guru(nilai) loop
    id_guru:=orang->>'id';
    if id_guru is null or id_guru='' then raise exception using errcode='22023',message='Guru tidak memiliki ID lama'; end if;
    insert into public.guru(id,nik,nip,name,email,teacher_type,status,started_on,address,contact,education,certification,base_salary,allowance,leave_quota,archived,allocation,allocation_confirmed,history_data,legacy_fields)
    values(id_guru,coalesce(orang->>'nik',''),coalesce(orang->>'nip',''),coalesce(orang->>'nama',''),coalesce(orang->>'email',''),coalesce(orang->>'tipe',''),coalesce(orang->>'status',''),coalesce(orang->>'mulai',''),coalesce(orang->>'alamat',''),coalesce(orang->>'kontak',''),coalesce(orang->>'pendidikan',''),coalesce(orang->>'sertifikasi',''),coalesce(nullif(orang->>'pokok','')::numeric,0),coalesce(nullif(orang->>'tunjangan','')::numeric,0),coalesce(nullif(orang->>'leaveQuota','')::integer,12),coalesce((orang->>'archived')::boolean,false),coalesce(nullif(orang->>'allocation','')::numeric,50),coalesce((orang->>'allocationConfirmed')::boolean,false),jsonb_strip_nulls(jsonb_build_object('assignmentBaseline',orang->'assignmentBaseline','assignmentTimeline',orang->'assignmentTimeline','salaryBaseline',orang->'salaryBaseline','salaryTimeline',orang->'salaryTimeline')),orang-array['id','nik','nip','nama','email','tipe','status','mulai','alamat','kontak','pendidikan','sertifikasi','pokok','tunjangan','leaveQuota','archived','allocation','allocationConfirmed','units','placements','placementHistory','assignmentBaseline','assignmentTimeline','salaryBaseline','salaryTimeline','shifts','components']);
    for unit_guru in select nilai from jsonb_array_elements_text(coalesce(orang->'units','[]'::jsonb)) as unit(nilai) loop insert into public.unit_guru values(id_guru,unit_guru); end loop;
    for kunci_objek,item in select kunci,nilai from jsonb_each(coalesce(orang->'placements','{}'::jsonb)) as penempatan(kunci,nilai) loop if kunci_objek in ('TK','PAUD') then insert into public.penempatan_guru(teacher_id,unit,placement) values(id_guru,kunci_objek,item); end if; end loop;
    for item in select nilai from jsonb_array_elements(coalesce(orang->'placementHistory','[]'::jsonb)) as riwayat(nilai) loop insert into public.riwayat_penempatan_guru(teacher_id,effective_date,effective_month,history) values(id_guru,nullif(item->>'date','')::date,nullif(item->>'month',''),item) on conflict do nothing; end loop;
    for kunci_objek,item in select kunci,nilai from jsonb_each(coalesce(orang->'shifts','{}'::jsonb)) as shift(kunci,nilai) loop if kunci_objek in ('TK','PAUD') then insert into public.shift_guru(teacher_id,unit,shift) values(id_guru,kunci_objek,item); end if; end loop;
    for item in select nilai from jsonb_array_elements(coalesce(orang->'components','[]'::jsonb)) as komponen(nilai) loop insert into public.komponen_gaji_guru(id,teacher_id,label,kind,amount,legacy_fields) values(coalesce(item->>'rid',id_guru||'-komponen-'||pg_catalog.md5(item::text)),id_guru,coalesce(item->>'label',''),coalesce(item->>'kind',''),coalesce(nullif(item->>'amount','')::numeric,0),item-array['rid','label','kind','amount']); end loop;
  end loop;

  for tanggal,entri in select kunci,nilai from jsonb_each(coalesce(sumber->'attendance5','{}'::jsonb)) as hari(kunci,nilai) loop
    for bagian,item in select kunci,nilai from jsonb_each(entri) as catatan(kunci,nilai) loop
      id_guru:=split_part(bagian,'|',1);unit_guru:=split_part(bagian,'|',2);
      insert into public.absensi(work_date,teacher_id,unit,status,check_in,check_out,note,verified,snapshot,source_key,legacy_record)
      values(tanggal::date,id_guru,unit_guru,coalesce(item->>'status','Belum Absen'),nullif(item->>'masuk','')::time,nullif(item->>'pulang','')::time,coalesce(item->>'ket',''),coalesce((item->>'verified')::boolean,false),item,bagian,item);
    end loop;
  end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'schedules','[]'::jsonb)) as jadwal(nilai) loop insert into public.jadwal_mengajar(rid,teacher_id,unit,weekday,start_date,end_date,start_time,end_time,schedule,source_record) values(item->>'rid',nullif(item->>'id',''),nullif(item->>'unit',''),nullif(item->>'weekday','')::smallint,nullif(item->>'date','')::date,nullif(item->>'end','')::date,nullif(item->>'time','')::time,nullif(item->>'finish','')::time,item,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'leaves','[]'::jsonb)) as izin(nilai) loop insert into public.pengajuan_izin(rid,teacher_id,unit,kind,start_date,end_date,note,status,decided_at,legacy_fields,source_record) values(item->>'rid',item->>'id',nullif(item->>'unit',''),coalesce(item->>'kind',''),(item->>'date')::date,coalesce(nullif(item->>'end','')::date,(item->>'date')::date),coalesce(item->>'note',''),coalesce(item->>'status','Menunggu'),nullif(item->>'decidedAt','')::timestamptz,item-array['rid','id','unit','kind','date','end','note','status','decidedAt'],item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'piket52','[]'::jsonb)) as piket(nilai) loop insert into public.jadwal_piket(rid,teacher_id,unit,weekday,work_date,start_time,piket,source_record) values(item->>'rid',item->>'id',item->>'unit',nullif(item->>'weekday','')::smallint,nullif(item->>'date','')::date,nullif(item->>'start','')::time,item,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'holidays5','[]'::jsonb)) as libur(nilai) loop insert into public.hari_libur(rid,holiday_date,unit,name,holiday,source_record) values(item->>'rid',(item->>'date')::date,coalesce(item->>'unit','Semua'),coalesce(item->>'name',''),item,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'early55','[]'::jsonb)) as pulang(nilai) loop insert into public.pengajuan_pulang_awal(id,teacher_id,unit,work_date,requested_time,note,status,decided_at,source_record) values(item->>'rid',item->>'id',item->>'unit',(item->>'date')::date,(item->>'time')::time,coalesce(item->>'note',''),coalesce(item->>'status','Menunggu'),nullif(item->>'decidedAt','')::timestamptz,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'documents','[]'::jsonb)) as dokumen(nilai) loop insert into public.dokumen_sekolah(rid,teacher_id,document,created_at,source_record) values(item->>'rid',nullif(item->>'id',''),item,nullif(item->>'createdAt','')::timestamptz,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'letters5','[]'::jsonb)) as surat(nilai) loop insert into public.surat_administrasi(rid,teacher_id,letter,created_at,source_record) values(item->>'rid',nullif(item->>'id',''),item,nullif(item->>'createdAt','')::timestamptz,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'training5','[]'::jsonb)) as pelatihan(nilai) loop insert into public.pelatihan_guru(rid,teacher_id,training,source_record) values(item->>'rid',nullif(item->>'id',''),item,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'contracts5','[]'::jsonb)) as kontrak(nilai) loop insert into public.kontrak_guru(rid,teacher_id,contract,source_record) values(item->>'rid',item->>'id',item,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'reviews5','[]'::jsonb)) as penilaian(nilai) loop insert into public.penilaian_kinerja(rid,teacher_id,review,source_record) values(item->>'rid',item->>'id',item,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'corrections5','[]'::jsonb)) as koreksi(nilai) loop insert into public.koreksi_absensi(teacher_id,unit,work_date,reason,before_record,corrected_record,created_at,source_record) values(item->>'id',item->>'unit',(item->>'date')::date,coalesce(item->>'reason',''),coalesce(item->'before','{}'::jsonb),coalesce(item->'after','{}'::jsonb),nullif(item->>'at','')::timestamptz,item); end loop;
  for item in select nilai from jsonb_array_elements(coalesce(sumber->'audit5','[]'::jsonb)) as audit(nilai) loop insert into public.log_audit(occurred_at,actor,action,details,source_record) values((item->>'at')::timestamptz,coalesce(item->>'actor',''),coalesce(item->>'action',''),item-array['at','actor','action'],item); end loop;
  for section_key,entri in select kunci,nilai from jsonb_each(coalesce(sumber->'verified5','{}'::jsonb)) as verifikasi(kunci,nilai) loop bulan:=left(section_key,7);id_guru:=substr(section_key,9);insert into public.verifikasi_gaji(teacher_id,payroll_month,snapshot,verified_at,source_record) values(id_guru,bulan,coalesce(entri->>'snapshot',''),coalesce(nullif(entri->>'at','')::timestamptz,now()),entri);end loop;
  for section_key,entri in select kunci,nilai from jsonb_each(coalesce(sumber->'final','{}'::jsonb)) as finalisasi(kunci,nilai) loop bulan:=left(section_key,7);id_guru:=substr(section_key,9);insert into public.penggajian(teacher_id,payroll_month,state,snapshot,finalized_at) values(id_guru,bulan,'final',entri,nullif(entri->>'finalized','')::timestamptz);end loop;
  for section_key,entri in select kunci,nilai from jsonb_each(coalesce(sumber->'paid','{}'::jsonb)) as pembayaran(kunci,nilai) loop bulan:=left(section_key,7);id_guru:=substr(section_key,9);insert into public.penggajian(teacher_id,payroll_month,state,snapshot,finalized_at,paid_at,payment_details) values(id_guru,bulan,case when sumber->'final' ? section_key then 'final' else 'draft' end,coalesce(sumber->'final'->section_key,'{}'::jsonb),nullif(sumber->'final'->section_key->>'finalized','')::timestamptz,case when jsonb_typeof(entri)='string' then (entri#>>'{}')::date else nullif(entri->>'date','')::date end,entri) on conflict on constraint penggajian_pkey do update set paid_at=excluded.paid_at,payment_details=excluded.payment_details;end loop;
  for section_key,entri in select kunci,nilai from jsonb_each(coalesce(sumber->'adjust5','{}'::jsonb)) as penyesuaian(kunci,nilai) loop bulan:=left(section_key,7);id_guru:=substr(section_key,9);for item in select nilai from jsonb_array_elements(entri) as baris(nilai) loop insert into public.penyesuaian_gaji(id,teacher_id,payroll_month,label,kind,amount,recurring,legacy_fields) values(item->>'rid',id_guru,bulan,coalesce(item->>'label',''),coalesce(item->>'kind','Tambah'),coalesce(nullif(item->>'amount','')::numeric,0),false,item-array['rid','label','kind','amount']);end loop;end loop;

  hash_sumber:=pg_catalog.md5(sumber::text);
  insert into public.riwayat_migrasi_data(source_revision,source_hash,imported_by,result) values(revisi_sumber,hash_sumber,session_user,jsonb_build_object('settings',1,'teachers',(select count(*) from public.guru),'legacy_source_preserved',true));
  return jsonb_build_object('settings',1,'teachers',(select count(*) from public.guru),'attendance',(select count(*) from public.absensi),'schedules',(select count(*) from public.jadwal_mengajar),'leave_requests',(select count(*) from public.pengajuan_izin),'payroll_records',(select count(*) from public.penggajian),'legacy_source_preserved',true);
end;
$$;

revoke all on function public.import_school_data_to_relational() from public, anon, authenticated, service_role;
