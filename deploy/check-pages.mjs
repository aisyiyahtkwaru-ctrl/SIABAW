import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from '../server/node_modules/pg/lib/index.js';
import { createClient } from '../server/node_modules/@supabase/supabase-js/dist/index.mjs';

const root=fileURLToPath(new URL('../pages-dist/',import.meta.url));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer(async(req,res)=>{
  try {
    const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(!pathname.startsWith('/SIABAW/')){res.writeHead(404);return res.end();}
    const relative=pathname.slice('/SIABAW/'.length)||'index.html';
    const file=path.resolve(root,relative.endsWith('/')?relative+'index.html':relative);
    if(!file.startsWith(root)){res.writeHead(403);return res.end();}
    res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.end(await fs.readFile(file));
  }catch{res.writeHead(404);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}/SIABAW/`;
const {chromium}=await import('file:///C:/Users/PC/AppData/Local/npm-cache/_npx/420ff84f11983ee5/node_modules/playwright/index.mjs');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const credentials=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
  await credentials.connect();
  let email;
  try{email=(await credentials.query("select email from public.akun_pengguna where active and role='admin' and supabase_user_id is not null limit 1")).rows[0]?.email;}finally{await credentials.end();}
  const authAdmin=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const link=await authAdmin.auth.admin.generateLink({type:'magiclink',email});
  if(link.error)throw link.error;
  const authClient=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const verified=await authClient.auth.verifyOtp({type:'magiclink',token_hash:link.data.properties.hashed_token});
  if(verified.error)throw verified.error;
  const page=await browser.newPage();const errors=[];const localApi=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.url().includes('/auth/v1/token')||r.url().includes('/rpc/client_link_current_admin'))console.log('Auth response',new URL(r.url()).pathname,r.status());});
  page.on('request',r=>{if(r.url().startsWith(origin)&&r.url().includes('/api/'))localApi.push(r.url());});
  // Prevent writes caused by attendance recovery while inspecting live data.
  await page.route(origin,async route=>{
    const response=await route.fetch();let html=await response.text();
    html=html.replace('  finishLogin();','  autoVerifyAttendance = () => false; finishLogin();');
    await route.fulfill({response,body:html});
  });
  await page.goto(origin);
  await page.locator('#admin-login-email').waitFor({state:'visible'});
  await page.locator('.admin-login-brand img').evaluate(i=>i.decode());
  assert.equal(await page.title(),'SIABAW — Admin');
  await page.evaluate(async session=>{
    const result=await schoolRepository.supabase.auth.setSession({access_token:session.access_token,refresh_token:session.refresh_token});
    if(result.error)throw result.error;
  },verified.data.session);
  await page.reload();
  try { await page.locator('#backend-login-gate').waitFor({state:'detached',timeout:20000}); }
  catch {console.log(await page.locator('.admin-login-form').evaluate(f=>({valid:f.checkValidity(),fields:[...f.querySelectorAll('input')].map(i=>({name:i.name,empty:!i.value,valid:i.validity.valid,disabled:i.disabled})),button:f.querySelector('button[type=submit]').textContent})));throw Error('Static login failed: '+await page.locator('#backend-login-status').textContent()+'; errors: '+errors.join(';'));}
  await page.evaluate(()=>route52('akun'));
  await page.locator('.teacher-auth-status-row').first().waitFor({timeout:30000});
  await page.locator('button[onclick^="editAppUser"]').first().waitFor();
  console.log('Static /SIABAW/: login admin, modul Pengguna, dan status sinkronisasi berhasil via Supabase.');
  await page.evaluate(()=>route52('guru'));
  const photos=page.locator('img.teacherphoto');
  if(await photos.count()){
    await photos.first().evaluate(i=>new Promise((resolve,reject)=>{
      const deadline=Date.now()+20000;
      const check=()=>{if(i.complete&&i.naturalWidth>0)return resolve(true);if(Date.now()>deadline)return reject(Error('Foto tidak termuat'));setTimeout(check,200);};check();
    }));
    console.log('Foto guru privat berhasil dimuat melalui URL sementara.');
    await page.locator('.photo-thumb').first().click();
    await page.locator('.photo-lightbox img').evaluate(img=>new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Lightbox photo not loaded')),15000);img.addEventListener('load',()=>{clearTimeout(timeout);resolve(true);},{once:true});if(img.complete&&img.naturalWidth){clearTimeout(timeout);resolve(true);}}));
    await page.locator('.photo-lightbox-close').click();
    const uploaded=await page.evaluate(async()=>{
      const teacher=db.people.find(g=>g.photo?.startsWith('/api/teacher-photos/'));
      const image=document.querySelector('img.teacherphoto');
      const blob=await (await fetch(image.src)).blob();
      const photo=await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.readAsDataURL(blob);});
      const result=await schoolRepository.request('/api/teacher-photos/'+teacher.id,{method:'POST',body:JSON.stringify({photo})});
      return result.photo===teacher.photo;
    });
    assert(uploaded,'Upload foto identik tidak mempertahankan object yang sama');
    console.log('Unggah foto melalui Edge lolos memakai foto identik tanpa mengganti profil.');
  }
  await page.evaluate(()=>route52('gps'));
  assert(await page.locator('#gps-settings').isVisible());
  // Check protected endpoints without changing any account or photo.
  const apiCheck=await page.evaluate(async()=>{
    const users=await schoolRepository.request('/api/users');
    const invalid=await schoolRepository.request('/api/attendance/gps/validate',{method:'POST',body:JSON.stringify({unit:'TK',location:{latitude:0,longitude:0,accuracy:10,capturedAt:new Date().toISOString()}})});
    return {users:Array.isArray(users.users),gps:typeof invalid.allowed==='boolean'};
  });
  assert(apiCheck.users&&apiCheck.gps);
  // Exercise Auth/DB changes only on a new disposable account, then remove it.
  const temporaryEmail=`siabaw-edge-${Date.now()}@example.test`;
  let temporaryId,temporaryAuthId;
  const cleanupDb=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
  await cleanupDb.connect();
  try{
    const created=await page.evaluate(async email=>schoolRepository.request('/api/users',{method:'POST',body:JSON.stringify({email,name:'Audit Edge sementara',role:'kepala_sekolah',password:crypto.randomUUID()+'aA1!'})}),temporaryEmail);
    temporaryId=created.user.id;
    temporaryAuthId=(await cleanupDb.query('select supabase_user_id from public.akun_pengguna where id=$1',[temporaryId])).rows[0].supabase_user_id;
    const changed=await page.evaluate(async id=>schoolRepository.request('/api/users/'+id,{method:'PATCH',body:JSON.stringify({name:'Audit Edge diperbarui',active:false,password:crypto.randomUUID()+'aA1!'})}),temporaryId);
    assert.equal(changed.user.active,false);
    const actual=await authAdmin.auth.admin.getUserById(temporaryAuthId);
    assert(Date.parse(actual.data.user.banned_until)>Date.now());
    console.log('Edge pembuatan akun, perubahan password/nama, dan penonaktifan lolos pada akun sementara.');
  }finally{
    const linked=(await cleanupDb.query('select id,supabase_user_id from public.akun_pengguna where email=$1',[temporaryEmail])).rows[0];
    if(linked){await cleanupDb.query('delete from public.sesi_pengguna where user_id=$1',[linked.id]);await cleanupDb.query('delete from public.akun_pengguna where id=$1',[linked.id]);temporaryAuthId=linked.supabase_user_id;}
    if(!temporaryAuthId)temporaryAuthId=(await cleanupDb.query('select id from auth.users where email=$1',[temporaryEmail])).rows[0]?.id;
    if(temporaryAuthId){const removed=await authAdmin.auth.admin.deleteUser(temporaryAuthId);if(removed.error)throw removed.error;}
    await cleanupDb.end();
  }
  await page.evaluate(()=>route52('laporan'));
  await page.evaluate(()=>loadExcelLibrary());
  assert.equal(await page.evaluate(()=>typeof ExcelJS),'object');
  const excel=page.waitForEvent('download');
  await page.evaluate(()=>exportCSV('guru'));
  assert((await excel).suggestedFilename().endsWith('.xlsx'));
  console.log('Aset Excel/GPS, daftar pengguna, dan validasi GPS tersedia tanpa Node server.');
  assert.deepEqual(errors,[]);
  assert.equal(localApi.length,0,'API request masih menuju server statis');
  await page.locator('header button[onclick="logoutUser()"]').click();
  await page.locator('#admin-login-email').waitFor({state:'visible',timeout:30000});
  console.log('Logout versi statis kembali ke login tanpa API Node.');
  const denied=await fetch(`${process.env.SUPABASE_URL}/functions/v1/siabaw-api/api/users`);
  assert.equal(denied.status,401);
  const maintenance=await fetch(`${process.env.SUPABASE_URL}/functions/v1/siabaw-api/maintenance`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(maintenance.status,401);
  console.log('Akses anonim dan pemanggilan maintenance tanpa kunci ditolak.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}

const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await db.connect();
try{
  const job=(await db.query("select schedule,active from cron.job where jobname='siabaw-maintenance'")).rows[0];
  assert.equal(job.schedule,'* * * * *');assert(job.active);
  console.log('Jadwal Supabase Cron setiap menit aktif.');
}finally{await db.end();}
