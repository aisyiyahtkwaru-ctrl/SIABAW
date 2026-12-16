import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { processTeacherAuthQueue, teacherAuthIdentity } from './teacher-auth-sync.js';

const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
const schema=`auth_sync_test_${Date.now()}`;
const rewrite=sql=>sql.replaceAll('public.',schema+'.').replaceAll('auth.users',schema+'.auth_users');
const connection={query:(sql,args)=>db.query(rewrite(sql),args),release(){}};
const pool={query:connection.query,connect:async()=>connection};
const identities=new Map();let failed=false;const calls=[];
const auth={
  async createUser(values){
    if(failed)throw Error('network unavailable');
    const id=crypto.randomUUID();const user={id,email:values.email,app_metadata:values.app_metadata,email_confirmed_at:new Date().toISOString(),banned_until:null};
    identities.set(id,user);calls.push({op:'create',id,password:values.password});
    await connection.query('insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values($1,$2,$3,now())',[id,user.email,user.app_metadata]);
    return {data:{user},error:null};
  },
  async getUserById(id){return {data:{user:identities.get(id)},error:identities.has(id)?null:{status:404}};},
  async updateUserById(id,values){
    if(failed)throw Error('network unavailable');
    if(!identities.has(id))return {error:{status:404}};
    const user=identities.get(id);Object.assign(user,values);
    if(values.ban_duration)user.banned_until=values.ban_duration==='none'?null:'2126-01-01T00:00:00Z';
    calls.push({op:'update',id,...values});
    await connection.query('update auth.users set email=$2,raw_app_meta_data=$3,banned_until=$4 where id=$1',[id,user.email,user.app_metadata,user.banned_until]);
    return {data:{user},error:null};
  }
};
const run=()=>processTeacherAuthQueue(pool,auth);
const account=async id=>(await connection.query("select * from public.akun_pengguna where teacher_id=$1",[id])).rows[0];
await db.connect();
try {
  await db.query(`create schema ${schema}`);
  await connection.query(`create table public.guru(id text primary key,name text,contact text,status text,archived boolean,legacy_fields jsonb);
    create table public.akun_pengguna(id uuid primary key default gen_random_uuid(),teacher_id text unique references public.guru(id) on delete cascade,
      role text,email text unique,display_name text,password_hash text,login_id text unique,birth_fingerprint text,active boolean,
      must_change_password boolean,supabase_user_id uuid,last_teacher_sync_at timestamptz,updated_at timestamptz);
    create table public.sesi_pengguna(user_id uuid);
    create table public.cadangan_data_sekolah(id text primary key);
    create table auth.users(id uuid primary key,email text unique,raw_app_meta_data jsonb,email_confirmed_at timestamptz,banned_until timestamptz);
    create function public.current_tk_aba_role() returns text language sql as $$select 'admin'::text$$;`);
  await db.query(rewrite(await fs.readFile(new URL('../supabase/migrations/202612170004_teacher_auth_sync.sql',import.meta.url),'utf8')));
  await connection.query("insert into public.guru values('t1','Guru Uji','081234567890','Aktif',false,'{\"birth\":\"1990-01-02\"}')");
  await run();let first=await account('t1');
  assert(first.active&&first.supabase_user_id);assert.equal(calls[0].password,'19900102');assert.equal(first.must_change_password,false);
  console.log('Akun baru dibuat dan tertaut otomatis.');
  const firstId=first.supabase_user_id;
  const unchangedCalls=calls.length;await run();assert.equal(calls.length,unchangedCalls);
  const count=calls.length;
  await connection.query("update public.guru set legacy_fields=legacy_fields||'{\"photo\":\"preview.png\"}' where id='t1'");
  await run();assert.equal(calls.length,count);
  await connection.query("update public.guru set name='Nama baru' where id='t1'");await run();
  assert.equal((await account('t1')).display_name,'Nama baru');assert.equal(calls.length,count);
  console.log('Perubahan nama/foto tidak mereset password.');
  await connection.query('begin');await connection.query("update public.guru set contact='081234567891' where id='t1'");await connection.query('rollback');
  await run();assert.equal((await account('t1')).login_id,'6281234567890');
  await connection.query("update public.guru set contact='081234567891' where id='t1'");assert.equal((await account('t1')).active,false);
  await run();assert.equal((await account('t1')).login_id,'6281234567891');assert.equal((await account('t1')).supabase_user_id,firstId);
  await connection.query("update public.guru set legacy_fields=legacy_fields||'{\"birth\":\"1991-02-03\"}' where id='t1'");await run();
  assert.equal(calls.at(-1).password,'19910203');
  console.log('Perubahan WhatsApp/tanggal lahir memperbarui Auth; rollback tidak memicu perubahan.');
  failed=true;await connection.query("update public.guru set contact='081234567892' where id='t1'");
  assert.equal((await run()).failed,1);assert.equal((await account('t1')).active,false);
  let job=(await connection.query("select * from public.antrean_sinkronisasi_auth_guru where teacher_id='t1'")).rows[0];
  assert.equal(job.state,'error');assert.equal(job.attempts,1);
  failed=false;await connection.query("update public.antrean_sinkronisasi_auth_guru set next_attempt_at=now() where teacher_id='t1'");await run();
  assert.equal((await account('t1')).login_id,'6281234567892');
  console.log('Kegagalan koneksi ditunda dan dicoba ulang tanpa mengaktifkan login lama.');
  await connection.query("insert into public.guru values('t2','Belum lengkap','','Aktif',false,'{}')");await run();
  assert.equal(await account('t2'),undefined);
  assert.equal((await connection.query("select state from public.antrean_sinkronisasi_auth_guru where teacher_id='t2'")).rows[0].state,'incomplete');
  await connection.query("update public.guru set contact='081234567892',legacy_fields='{\"birth\":\"1990-02-02\"}' where id='t2'");assert.equal((await run()).failed,1);
  assert.equal(await account('t2'),undefined);
  console.log('Data tidak lengkap dan nomor duplikat tidak membuat akun yang salah.');
  await connection.query("update public.guru set contact='081234567894' where id='t2'");await run();assert((await account('t2')).active);
  console.log('Data dilengkapi: akun tertunda dibuat otomatis tanpa tindakan manual.');
  await connection.query("update public.guru set status='Nonaktif' where id='t1'");await run();
  assert.equal((await account('t1')).active,false);assert(identities.get(firstId).banned_until);
  await connection.query("update public.guru set contact='081234567893',status='Aktif' where id='t1'");await run();
  assert.equal((await account('t1')).active,true);assert.equal(identities.get(firstId).banned_until,null);
  await connection.query("delete from public.guru where id='t1'");await run();assert(identities.get(firstId).banned_until);
  console.log('Nonaktif, aktif kembali, serta guru dihapus: akses Auth mengikuti data guru.');
  assert.equal(teacherAuthIdentity({contact:'abc',birth:'2026-02-31',status:'Aktif',archived:false}).ready,false);
  console.log('Semua pengujian lolos pada schema terisolasi dan Auth tiruan; akun produksi tidak diubah.');
} finally {
  await db.query('rollback').catch(()=>{});await db.query(`drop schema if exists ${schema} cascade`);await db.end();
}
