// Authentication is verified here against Supabase Auth and the active school
// account. JWT gateway validation is disabled to support current signing keys.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import pg from 'npm:pg@8.23.1';
import { processTeacherAuthQueue } from './shared/teacher-auth-sync.js';
import { cleanupTeacherPhotos, discoverUnusedPhotos, uploadWithPhotoLease } from './shared/teacher-photo-cleanup.js';
import { storeTeacherPhoto } from './shared/teacher-photos.js';
import { evaluateGps } from './shared/gps-attendance.js';
import { hashPassword } from './password.ts';

const url=Deno.env.get('SUPABASE_URL')!;
const serviceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(12000)})}});
const pool=new pg.Pool({connectionString:Deno.env.get('SIABAW_DATABASE_URL'),ssl:{rejectUnauthorized:false},max:2,idleTimeoutMillis:5000,connectionTimeoutMillis:10000});
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info, x-maintenance-key','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS','Cache-Control':'no-store'};
function json(body:unknown,status=200){return new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json'}});}
async function secretMatches(given:string,wanted:string){
  if(!given||!wanted)return false;
  const digest=async(value:string)=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
  const [a,b]=await Promise.all([digest(given),digest(wanted)]);let difference=0;for(let i=0;i<a.length;i++)difference|=a[i]^b[i];return difference===0;
}
function fail(message:string,status=400):never{throw Object.assign(new Error(message),{status});}
const validRoles=['admin','kepala_sekolah'];
const usernamePattern=/^[a-z][a-z0-9._-]{2,31}$/;
async function loginByUsername(request:Request){
  const body=await bodyOf(request);
  const identifier=typeof body.username==='string'?body.username.trim().toLowerCase():'';
  if(!usernamePattern.test(identifier)||typeof body.password!=='string'||!body.password||body.password.length>1024)fail('Nama pengguna atau password belum sesuai.',401);
  // A persistent, atomic IP budget works across isolates and cold starts. Only
  // hashes are stored; neither entered passwords nor email mappings are exposed.
  const ip=request.headers.get('x-forwarded-for')?.split(',')[0].trim()||'unknown';
  const hash=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(serviceKey+value)))).map(x=>x.toString(16).padStart(2,'0')).join('');
  const key=await hash('username-login:'+ip);
  const limit=(await pool.query(`insert into public.batas_login_nama_pengguna(key_hash,attempts) values($1,1)
    on conflict(key_hash) do update set attempts=case when batas_login_nama_pengguna.window_started_at<now()-interval '15 minutes' then 1 else batas_login_nama_pengguna.attempts+1 end,
    window_started_at=case when batas_login_nama_pengguna.window_started_at<now()-interval '15 minutes' then now() else batas_login_nama_pengguna.window_started_at end returning attempts`,[key])).rows[0];
  if(limit.attempts>15)fail('Terlalu banyak percobaan masuk. Silakan coba lagi setelah 15 menit.',429);
  const account=(await pool.query("select id,email,supabase_user_id from public.akun_pengguna where username=$1 and active and role in ('admin','kepala_sekolah')",[identifier])).rows[0];
  const anon=Deno.env.get('SUPABASE_ANON_KEY')!;
  const loginClient=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(u,o)=>fetch(u,{...o,signal:AbortSignal.timeout(12000)})}});
  const response=await loginClient.auth.signInWithPassword({email:account?.email||'unknown-'+await hash(identifier)+'@invalid.example',password:body.password});
  if(response.error||!account?.supabase_user_id||response.data.user?.id!==account.supabase_user_id||!response.data.session){
    if(response.data.session)await loginClient.auth.signOut({scope:'local'});
    fail('Nama pengguna atau password belum sesuai.',401);
  }
  // Recheck school authorization after Auth completes (account may be disabled).
  if(!(await pool.query("select id from public.akun_pengguna where id=$1 and active and username=$2 and supabase_user_id=$3 and role in ('admin','kepala_sekolah')",[account.id,identifier,response.data.user.id])).rowCount){await loginClient.auth.signOut({scope:'local'});fail('Nama pengguna atau password belum sesuai.',401);}
  await pool.query("delete from public.batas_login_nama_pengguna where window_started_at<now()-interval '1 day'");
  return json({session:{access_token:response.data.session.access_token,refresh_token:response.data.session.refresh_token}});
}
async function accountManager(request:Request){
  const token=request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if(!token)fail('Silakan masuk kembali.',401);
  const {data,error}=await admin.auth.getUser(token);
  if(error||!data.user?.email_confirmed_at)fail('Sesi tidak valid. Silakan masuk kembali.',401);
  const account=(await pool.query("select id,supabase_user_id,role from public.akun_pengguna where supabase_user_id=$1 and active and role in ('admin','kepala_sekolah')",[data.user.id])).rows[0];
  if(!account)fail('Akses admin diperlukan.',403);
  return account;
}
async function bodyOf(request:Request){
  if(Number(request.headers.get('content-length')||0)>900000)fail('Permintaan terlalu besar.',413);
  const text=await request.text();if(text.length>900000)fail('Permintaan terlalu besar.',413);
  try{const body=JSON.parse(text);if(!body||typeof body!=='object'||Array.isArray(body))fail('Data tidak valid.');return body;}catch{fail('Data tidak valid.');}
}
async function manageUsers(request:Request,path:string,actor:{id:string}){
  if(path==='/api/users'&&request.method==='GET')return json({users:(await pool.query("select id,email,username,display_name as name,role,active,created_at,updated_at from public.akun_pengguna where role in ('admin','kepala_sekolah') order by lower(display_name)")).rows});
  const body=await bodyOf(request);
  const username=body.username===undefined?undefined:String(body.username).trim().toLowerCase()||null;
  if(username!==undefined&&username!==null&&!usernamePattern.test(username))fail('Nama pengguna harus 3–32 karakter: huruf kecil, angka, titik, garis bawah, atau tanda hubung.');
  if(username&&(await pool.query('select id from public.akun_pengguna where username=$1 and id::text<>$2',[username,path.split('/').pop()||''])).rowCount)fail('Nama pengguna sudah digunakan.',409);
  if(path==='/api/users'&&request.method==='POST'){
    const {email,name,role,password}=body;
    if(typeof email!=='string'||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof name!=='string'||!name.trim()||name.length>100||!validRoles.includes(role)||typeof password!=='string'||password.length<10||password.length>1024)fail('Isi nama, email, peran, dan password minimal 10 karakter.');
    // Never link an unrelated Auth account by email. createUser must succeed.
    const created=await admin.auth.admin.createUser({email:email.trim().toLowerCase(),password,email_confirm:true});
    if(created.error)fail('Akun login tidak dapat dibuat. Email mungkin sudah digunakan.',409);
    try{
      const result=await pool.query(`insert into public.akun_pengguna(email,display_name,role,password_hash,supabase_user_id,username)
        values($1,$2,$3,$4,$5,$6) returning id,email,username,display_name as name,role,active`,[email.trim().toLowerCase(),name.trim(),role,await hashPassword(password),created.data.user.id,username||null]);
      return json({user:result.rows[0]},201);
    }catch(error){await admin.auth.admin.deleteUser(created.data.user.id);throw error;}
  }
  const id=path.match(/^\/api\/users\/([0-9a-f-]{36})$/i)?.[1];
  if(!id||request.method!=='PATCH')fail('Endpoint tidak ditemukan.',404);
  const {active,role,password,name}=body;
  if(active!==undefined&&typeof active!=='boolean'||role!==undefined&&!validRoles.includes(role)||name!==undefined&&(typeof name!=='string'||!name.trim()||name.length>100)||password!==undefined&&(typeof password!=='string'||password.length<10||password.length>1024))fail('Perubahan akun tidak valid.');
  if(actor.id===id&&active===false)fail('Akun yang sedang digunakan tidak dapat dinonaktifkan.');
  const client=await pool.connect();
  let provisionedAuthId:string|null=null;
  try{
    await client.query('begin');await client.query("select pg_advisory_xact_lock(hashtext('siabaw-user-management'))");
    const target=(await client.query("select * from public.akun_pengguna where id=$1 and role in ('admin','kepala_sekolah') for update",[id])).rows[0];
    if(!target)fail('Akun tidak ditemukan.',404);
    if(actor.id===id&&role!==undefined&&role!==target.role)fail('Peran akun yang sedang digunakan tidak dapat diubah.');
    if(active===false&&(await client.query("select count(*)::int as count from public.akun_pengguna where active and role in ('admin','kepala_sekolah')")).rows[0].count<=1)fail('Akun admin aktif terakhir tidak dapat dinonaktifkan.');
    let newAuthId=target.supabase_user_id;
    if(!newAuthId){
      if(!password)fail('Isi password baru untuk menyiapkan akun login ini.');
      const created=await admin.auth.admin.createUser({email:target.email,password,email_confirm:true,app_metadata:{tk_aba_account_id:id},...((active??target.active)===false?{ban_duration:'876000h'}:{})});
      if(created.error)fail('Akun login belum dapat dibuat. Email mungkin sudah digunakan.',409);
      newAuthId=created.data.user.id;
      provisionedAuthId=newAuthId;
    }
    // Disable school access before changing Auth, then restore only on success.
    const update={...(password?{password}:{}),...(active!==undefined?{ban_duration:active?'none':'876000h'}:{})};
    if(Object.keys(update).length){const result=await admin.auth.admin.updateUserById(newAuthId,update);if(result.error)fail('Akun login belum dapat diperbarui. Coba kembali.',502);}
    const result=await client.query(`update public.akun_pengguna set active=coalesce($2,active),role=coalesce($3,role),display_name=coalesce($4,display_name),
      password_hash=coalesce($5,password_hash),username=case when $6 then $7 else username end,supabase_user_id=$8,updated_at=now()
      where id=$1 returning id,email,username,display_name as name,role,active`,[id,active??null,role??null,name?.trim()||null,password?await hashPassword(password):null,username!==undefined,username??null,newAuthId]);
    await client.query('delete from public.sesi_pengguna where user_id=$1',[id]);await client.query('commit');return json({user:result.rows[0]});
  }catch(error){await client.query('rollback');if(provisionedAuthId)await admin.auth.admin.deleteUser(provisionedAuthId);throw error;}finally{client.release();}
}

function schoolParts(date:Date){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return {day:`${parts.year}-${parts.month}-${parts.day}`,minute:Number(parts.hour)*60+Number(parts.minute)};
}
function dayNumber(day:string){return new Date(`${day}T12:00:00Z`).getUTCDay();}
function timeMinute(value:unknown,fallback='23:59'){
  const time=typeof value==='string'&&/^\d{2}:\d{2}/.test(value)?value:fallback;
  const [hour,minute]=time.split(':').map(Number);return hour*60+minute;
}
function validTime(value:unknown){return typeof value==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value);}
function assignedUnits(person:any,day:string){
  const changes=(person.assignmentTimeline||[]).filter((x:any)=>x.date<=day).sort((a:any,b:any)=>b.date.localeCompare(a.date));
  return changes[0]?.units||person.assignmentBaseline||person.units||[];
}
function approvedLeave(payload:any,personId:string,unit:string,day:string,record:any){
  if(!record.leaveId||!['Izin','Sakit','Cuti','Dinas Sekolah'].includes(record.status))return false;
  return (payload.leaves||[]).some((leave:any)=>leave.rid===record.leaveId&&leave.id===personId&&leave.status==='Disetujui'&&(!leave.unit||leave.unit===unit)&&leave.date<=day&&leave.end>=day&&leave.kind===record.status);
}
function effectiveShift(payload:any,person:any,unit:string,day:string,record:any){
  const weekday=dayNumber(day);
  const duty=(payload.piket52||[]).find((item:any)=>item.id===person.id&&item.unit===unit&&(item.date===day||item.date===undefined&&Number(item.weekday)===weekday));
  const settings=payload.settings?.[unit]||{};
  const base={...settings,...person.shifts?.[unit],...(duty?{start:duty.start||settings.piketStart||'06:30'}:{})};
  const snapshot=record.shiftSnapshot||{};
  return {...base,...snapshot,piket:snapshot.piket??Boolean(duty),source:snapshot.source||(duty?'piket':person.shifts?.[unit]?'khusus':'normal')};
}
async function autoVerifyAttendance(){
  const {rows}=await pool.query("select payload,revision from public.cadangan_data_sekolah where id='tk-aba'");
  const base=rows[0]?.payload,revision=rows[0]?.revision;
  if(!base||!Number.isSafeInteger(Number(revision)))return {inserted:0,reason:'snapshot_unavailable'};
  const now=schoolParts(new Date());
  const start=new Date(`${now.day}T12:00:00Z`);start.setUTCDate(start.getUTCDate()-7);
  const first=start.toISOString().slice(0,10);
  const next=structuredClone(base);
  next.attendance5??={};
  let inserted=0,verified=0;
  for(let cursor=new Date(`${first}T12:00:00Z`);cursor.toISOString().slice(0,10)<=now.day;cursor.setUTCDate(cursor.getUTCDate()+1)){
    const day=cursor.toISOString().slice(0,10),weekday=cursor.getUTCDay();
    if(weekday===0)continue;
    for(const person of next.people||[]){
      if(person.archived||person.status!=='Aktif'||person.mulai&&person.mulai>day||person.archivedAt&&day>=person.archivedAt)continue;
      for(const unit of assignedUnits(person,day)){
        const key=`${person.id}|${unit}`;
        const existing=next.attendance5[day]?.[key];
        if((next.holidays5||[]).some((h:any)=>h.date===day&&(h.unit===unit||h.unit==='Semua'||h.all===true)))continue;
        const shift=effectiveShift(next,person,unit,day,existing||{});
        if(!Array.isArray(shift.days)||!shift.days.includes(weekday))continue;
        if(existing?.verified||existing?.correctionPending||existing?.verifiedAt)continue;
        if(Object.keys(next.final||{}).some((payrollKey:string)=>payrollKey.endsWith(`-${person.id}`)&&payrollKey.slice(0,7)===day.slice(0,7)))continue;
        if(existing&&approvedLeave(next,person.id,unit,day,existing)){
          next.attendance5[day][key]={...existing,verified:true,correctionPending:false,verifiedBy:'system',verifiedAt:new Date().toISOString()};
          verified++;
          continue;
        }
        if(existing&&['Izin','Sakit','Cuti','Dinas Sekolah'].includes(existing.status))continue;
        let status='';
        if(existing?.masuk){
          if(!existing.pulang)continue;
          if(!validTime(shift.start))continue;
          const late=timeMinute(existing.masuk)>timeMinute(shift.start)+Number(shift.grace||0);
          status=late?'Terlambat':'Hadir';
        }else{
          if(existing?.pulang)continue;
          if(day===now.day&&now.minute<timeMinute(shift.end))continue;
          status='Alpa';
        }
        const shiftSnapshot=existing?.shiftSnapshot||{start:shift.start,end:shift.end,grace:Number(shift.grace)||0,days:[...shift.days],piket:Boolean(shift.piket),source:shift.source};
        next.attendance5[day]??={};
        next.attendance5[day][key]={...(existing||{masuk:'',pulang:'',ket:''}),status,shiftSnapshot,verified:true,correctionPending:false,verifiedBy:'system',verifiedAt:new Date().toISOString()};
        if(existing)verified++;else inserted++;
      }
    }
  }
  if(!inserted&&!verified)return {inserted:0,verified:0};
  const saved=await pool.query('select payload,revision from public.simpan_perubahan_relasi($1::jsonb,$2::jsonb,$3::bigint,$4::text)',[base,next,Number(revision),'siabaw-maintenance']);
  const changed=Number(saved.rows[0]?.revision)>Number(revision);
  return {inserted:changed?inserted:0,verified:changed?verified:0};
}

export async function handler(request:Request):Promise<Response>{
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  try{
    const path=new URL(request.url).pathname.replace(/^.*\/siabaw-api/,'');
    if(path==='/login'&&request.method==='POST')return await loginByUsername(request);
    if(path==='/maintenance'&&request.method==='POST'){
      if(!await secretMatches(request.headers.get('x-maintenance-key')||'',Deno.env.get('SIABAW_MAINTENANCE_KEY')||''))fail('Tidak diizinkan.',401);
      const auth=await processTeacherAuthQueue(pool,admin.auth.admin,{limit:2});
      const discovered=await discoverUnusedPhotos(pool);
      const photos=await cleanupTeacherPhotos(pool,{limit:3});
      const attendance=await autoVerifyAttendance();
      return json({auth,discovered,photos,attendance});
    }
    const actor=await accountManager(request);
    if(path.startsWith('/api/users'))return await manageUsers(request,path,actor);
    if(path==='/api/teacher-accounts/status'&&request.method==='GET')return json((await pool.query('select public.teacher_account_sync_status_data() as result')).rows[0].result);
    const teacherId=path.match(/^\/api\/teacher-photos\/([\w-]+)$/)?.[1];
    if(teacherId&&request.method==='POST'){
      if(!(await pool.query('select id from public.guru where id=$1',[teacherId])).rowCount)fail('Guru tidak ditemukan.',404);
      const body=await bodyOf(request);const photo=await uploadWithPhotoLease(pool,()=>storeTeacherPhoto(teacherId,body.photo));return json({photo});
    }
    if(path==='/api/attendance/gps/validate'&&request.method==='POST'){
      const body=await bodyOf(request);if(!['TK','PAUD'].includes(body.unit))fail('Unit tidak valid.');
      const row=(await pool.query("select settings,clock_timestamp() as now from public.pengaturan_sekolah where school_id='tk-aba'")).rows[0];
      return json({...evaluateGps(row?.settings?.gps?.[body.unit],body.location,new Date(row?.now)),unit:body.unit,serverNow:row?.now});
    }
    if(path==='/api/health')return json({ok:true,authEnabled:true,supabaseConfigured:true,relationalReady:true});
    fail('Endpoint tidak ditemukan.',404);
  }catch(error){const e=error as Error&{status?:number;code?:string};console.error('SIABAW function request failed:',e.status||500,e.code||'');return json({error:e.status?e.message:'Layanan administrasi belum dapat diproses. Silakan coba lagi.'},e.status||502);}
}
Deno.serve(handler);
