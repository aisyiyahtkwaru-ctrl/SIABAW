import crypto from 'node:crypto';
import argon2 from 'argon2';
import { createClient } from '@supabase/supabase-js';
import { normalizePhone, normalizeBirth } from './teacher-accounts.js';

const fingerprint = birth => crypto.createHash('sha256').update(birth).digest('hex');
const emailFor = phone => `guru.${phone}@tk-aba.local`;

export function teacherAuthIdentity(teacher) {
  const phone = normalizePhone(teacher?.contact);
  const birth = normalizeBirth(teacher?.birth);
  const enabled = teacher?.status === 'Aktif' && !teacher?.archived;
  return { phone, birth, enabled, ready: Boolean(enabled && phone && birth),
    missing: [!phone && 'WhatsApp', !birth && 'tanggal lahir'].filter(Boolean),
    fingerprint: birth ? fingerprint(birth) : null };
}

// No passwords or service keys are stored in the queue or returned to the UI.
export async function reconcileTeacherAuth(client, auth, teacherId, previousAuthId) {
  const teacher = (await client.query("select id,name,contact,status,archived,legacy_fields->>'birth' as birth from public.guru where id=$1 for update",[teacherId])).rows[0];
  const account = (await client.query("select * from public.akun_pengguna where teacher_id=$1 and role='guru' for update",[teacherId])).rows[0];
  const identity = teacherAuthIdentity(teacher);
  let authId = account?.supabase_user_id || previousAuthId;
  if (!teacher || !identity.ready) {
    if (authId) {
      const { error } = await auth.updateUserById(authId,{ban_duration:'876000h'});
      if (error && error.status !== 404) throw error;
    }
    if (account) {
      await client.query("update public.akun_pengguna set active=false,login_id=null,email='guru.disabled.'||id::text||'@tk-aba.local',updated_at=now(),last_teacher_sync_at=now() where id=$1",[account.id]);
      await client.query('delete from public.sesi_pengguna where user_id=$1',[account.id]);
    }
    return { state:teacher && identity.enabled ? 'incomplete' : 'synced', authId, message:teacher && identity.enabled ? 'Lengkapi '+identity.missing.join(' dan ')+'.' : null };
  }
  // Detect duplicates before altering Auth; never link an unrelated existing user.
  const conflict = (await client.query("select id from public.akun_pengguna where (login_id=$1 or lower(email)=lower($2)) and teacher_id is distinct from $3",[identity.phone,emailFor(identity.phone),teacherId])).rows[0];
  const duplicate = (await client.query("select id,contact from public.guru where id<>$1 and status='Aktif' and not archived",[teacherId])).rows.find(g=>normalizePhone(g.contact)===identity.phone);
  if (conflict || duplicate) throw Error('Nomor WhatsApp sudah digunakan guru lain. Periksa data guru.');

  let existing = null;
  if (authId) {
    const result = await auth.getUserById(authId);
    if (result.error && result.error.status !== 404) throw result.error;
    existing = result.data?.user;
    if (!existing) authId = null;
  }
  // Recover an Auth user created before a database/network failure, but only
  // with a verified server-owned teacher binding in app_metadata.
  if (!authId) {
    const recover = (await client.query("select id,raw_app_meta_data from auth.users where lower(email)=lower($1)",[emailFor(identity.phone)])).rows[0];
    if (recover) {
      if (recover.raw_app_meta_data?.tk_aba_teacher_id !== teacherId) throw Error('Identitas login sudah dipakai akun lain; akun tidak ditautkan otomatis.');
      authId = recover.id;
      const result = await auth.getUserById(authId);
      if (result.error) throw result.error;
      existing = result.data.user;
    }
  }
  const changed = !account || account.auth_login_id !== identity.phone || account.auth_birth_fingerprint !== identity.fingerprint || !existing;
  const email = emailFor(identity.phone);
  if (!authId) {
    const {data,error} = await auth.createUser({email,password:identity.birth.replaceAll('-',''),email_confirm:true,app_metadata:{tk_aba_teacher_id:teacherId}});
    if (error) throw error;
    authId = data.user.id;
  } else {
    const updates = {};
    if (existing.email?.toLowerCase() !== email) { updates.email=email;updates.email_confirm=true; }
    if (changed) updates.password=identity.birth.replaceAll('-','');
    if (existing.banned_until && Date.parse(existing.banned_until)>Date.now()) updates.ban_duration='none';
    if (existing.app_metadata?.tk_aba_teacher_id !== teacherId) updates.app_metadata={...existing.app_metadata,tk_aba_teacher_id:teacherId};
    if (Object.keys(updates).length) {
      const {error}=await auth.updateUserById(authId,updates);
      if(error)throw error;
    }
  }
  const passwordHash = changed || !account ? await argon2.hash(identity.birth.replaceAll('-',''),{type:argon2.argon2id}) : null;
  if (account) {
    await client.query(`update public.akun_pengguna set email=$2,display_name=$3,login_id=$4,birth_fingerprint=$5,
      password_hash=coalesce($6,password_hash),active=true,must_change_password=false,supabase_user_id=$7,
      auth_login_id=$4,auth_birth_fingerprint=$5,auth_synced_at=now(),last_teacher_sync_at=now(),updated_at=now() where id=$1`,
    [account.id,email,teacher.name.trim(),identity.phone,identity.fingerprint,passwordHash,authId]);
    if(changed)await client.query('delete from public.sesi_pengguna where user_id=$1',[account.id]);
  } else {
    await client.query(`insert into public.akun_pengguna(email,display_name,role,password_hash,teacher_id,login_id,birth_fingerprint,
      active,must_change_password,supabase_user_id,auth_login_id,auth_birth_fingerprint,auth_synced_at,last_teacher_sync_at)
      values($1,$2,'guru',$3,$4,$5,$6,true,false,$7,$5,$6,now(),now())`,
    [email,teacher.name.trim(),passwordHash,teacherId,identity.phone,identity.fingerprint,authId]);
  }
  return {state:'synced',authId,message:null};
}

export async function processTeacherAuthQueue(pool, auth, {limit=10}={}) {
  const result={synced:0,incomplete:0,failed:0};
  for(let i=0;i<limit;i++) {
    const client=await pool.connect();
    try {
      await client.query('begin');
      await client.query("select pg_advisory_xact_lock(hashtext('tk-aba-relational-save'))");
      await client.query("select id from public.cadangan_data_sekolah order by id for update");
      const entry=(await client.query("select * from public.antrean_sinkronisasi_auth_guru where state in ('pending','error') and next_attempt_at<=now() order by updated_at,teacher_id limit 1 for update skip locked")).rows[0];
      if(!entry){await client.query('commit');break;}
      await client.query('savepoint sync_account');
      try {
        const next=await reconcileTeacherAuth(client,auth,entry.teacher_id,entry.auth_user_id);
        await client.query("update public.antrean_sinkronisasi_auth_guru set state=$2,auth_user_id=$3,last_error=$4,attempts=0,updated_at=now() where teacher_id=$1",[entry.teacher_id,next.state,next.authId||null,next.message]);
        result[next.state]++;
      } catch(error) {
        await client.query('rollback to savepoint sync_account');
        // Never expose SDK error bodies, tokens, email, or passwords in status.
        const message = /Nomor WhatsApp|akun lain|tidak ditautkan/.test(error.message||'') ? error.message : 'Koneksi sinkronisasi akun belum tersedia. Sistem akan mencoba lagi.';
        await client.query(`update public.antrean_sinkronisasi_auth_guru set state='error',attempts=attempts+1,last_error=$2,
          next_attempt_at=now()+make_interval(secs=>least(3600,(15*power(2,least(attempts,8)))::integer)),updated_at=now() where teacher_id=$1`,[entry.teacher_id,message]);
        result.failed++;
      }
      await client.query('commit');
    } catch(error) {await client.query('rollback').catch(()=>{});throw error;}
    finally {client.release();}
  }
  return result;
}

export function startTeacherAuthSync(pool) {
  if(!pool||!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY)return null;
  const admin=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(12000)})}});
  let running=false;
  const run=async()=>{
    if(running)return;
    running=true;
    try {await processTeacherAuthQueue(pool,admin.auth.admin);}
    catch {console.error('Teacher Auth synchronization deferred; automatic retry scheduled.');}
    finally {running=false;}
  };
  const timer=setInterval(run,15000);timer.unref();void run();
  return {wake:run,stop:()=>clearInterval(timer)};
}

export async function getTeacherAuthStatus(pool) {
  const {rows}=await pool.query('select public.teacher_account_sync_status_data() as result');
  return rows[0].result;
}
