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
  if(path==='/api/users'&&request.method==='GET')return json({users:(await pool.query("select id,email,display_name as name,role,active,created_at,updated_at from public.akun_pengguna where role in ('admin','kepala_sekolah') order by lower(display_name)")).rows});
  const body=await bodyOf(request);
  if(path==='/api/users'&&request.method==='POST'){
    const {email,name,role,password}=body;
    if(typeof email!=='string'||email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof name!=='string'||!name.trim()||name.length>100||!validRoles.includes(role)||typeof password!=='string'||password.length<10||password.length>1024)fail('Isi nama, email, peran, dan password minimal 10 karakter.');
    // Never link an unrelated Auth account by email. createUser must succeed.
    const created=await admin.auth.admin.createUser({email:email.trim().toLowerCase(),password,email_confirm:true});
    if(created.error)fail('Akun login tidak dapat dibuat. Email mungkin sudah digunakan.',409);
    try{
      const result=await pool.query(`insert into public.akun_pengguna(email,display_name,role,password_hash,supabase_user_id)
        values($1,$2,$3,$4,$5) returning id,email,display_name as name,role,active`,[email.trim().toLowerCase(),name.trim(),role,await hashPassword(password),created.data.user.id]);
      return json({user:result.rows[0]},201);
    }catch(error){await admin.auth.admin.deleteUser(created.data.user.id);throw error;}
  }
  const id=path.match(/^\/api\/users\/([0-9a-f-]{36})$/i)?.[1];
  if(!id||request.method!=='PATCH')fail('Endpoint tidak ditemukan.',404);
  const {active,role,password,name}=body;
  if(active!==undefined&&typeof active!=='boolean'||role!==undefined&&!validRoles.includes(role)||name!==undefined&&(typeof name!=='string'||!name.trim()||name.length>100)||password!==undefined&&(typeof password!=='string'||password.length<10||password.length>1024))fail('Perubahan akun tidak valid.');
  if(actor.id===id&&(active===false||role!==undefined))fail('Status dan peran akun yang sedang digunakan tidak dapat diubah.');
  const client=await pool.connect();
  try{
    await client.query('begin');await client.query("select pg_advisory_xact_lock(hashtext('siabaw-user-management'))");
    const target=(await client.query("select * from public.akun_pengguna where id=$1 and role in ('admin','kepala_sekolah') for update",[id])).rows[0];
    if(!target)fail('Akun tidak ditemukan.',404);
    if(active===false&&(await client.query("select count(*)::int as count from public.akun_pengguna where active and role in ('admin','kepala_sekolah')")).rows[0].count<=1)fail('Akun admin aktif terakhir tidak dapat dinonaktifkan.');
    if(!target.supabase_user_id)fail('Akun belum tertaut ke Auth. Hubungi pengelola.');
    // Disable school access before changing Auth, then restore only on success.
    const update={...(password?{password}:{}),...(active!==undefined?{ban_duration:active?'none':'876000h'}:{})};
    if(Object.keys(update).length){const result=await admin.auth.admin.updateUserById(target.supabase_user_id,update);if(result.error)fail('Akun login belum dapat diperbarui. Coba kembali.',502);}
    const result=await client.query(`update public.akun_pengguna set active=coalesce($2,active),role=coalesce($3,role),display_name=coalesce($4,display_name),
      password_hash=coalesce($5,password_hash),updated_at=now() where id=$1 returning id,email,display_name as name,role,active`,[id,active??null,role??null,name?.trim()||null,password?await hashPassword(password):null]);
    await client.query('delete from public.sesi_pengguna where user_id=$1',[id]);await client.query('commit');return json({user:result.rows[0]});
  }catch(error){await client.query('rollback');throw error;}finally{client.release();}
}

export async function handler(request:Request):Promise<Response>{
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  try{
    const path=new URL(request.url).pathname.replace(/^.*\/siabaw-api/,'');
    if(path==='/maintenance'&&request.method==='POST'){
      if(!await secretMatches(request.headers.get('x-maintenance-key')||'',Deno.env.get('SIABAW_MAINTENANCE_KEY')||''))fail('Tidak diizinkan.',401);
      const auth=await processTeacherAuthQueue(pool,admin.auth.admin,{limit:2});
      const discovered=await discoverUnusedPhotos(pool);
      const photos=await cleanupTeacherPhotos(pool,{limit:3});
      return json({auth,discovered,photos});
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
