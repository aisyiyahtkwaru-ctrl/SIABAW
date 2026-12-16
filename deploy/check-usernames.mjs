import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from '../server/node_modules/pg/lib/index.js';
import {createClient} from '../server/node_modules/@supabase/supabase-js/dist/index.mjs';
const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});await db.connect();
const auth=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const client=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const root=process.env.SUPABASE_URL+'/functions/v1/siabaw-api';
const makeClient=()=>createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
let token;const temp=[];const sessions=[];
async function request(path,method='GET',body,bearer=token){
  const response=await fetch(root+path,{method,headers:{'Content-Type':'application/json',apikey:process.env.SUPABASE_PUBLISHABLE_KEY,...(bearer?{Authorization:'Bearer '+bearer}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {status:response.status,body:await response.json()};
}
try{
  const account=(await db.query("select email from public.akun_pengguna where username='admin' and active")).rows[0];
  const link=await auth.auth.admin.generateLink({type:'magiclink',email:account.email});if(link.error)throw link.error;
  const verified=await client.auth.verifyOtp({type:'magiclink',token_hash:link.data.properties.hashed_token});if(verified.error)throw verified.error;
  token=verified.data.session.access_token;
  for(const role of ['admin','kepala_sekolah']){
    const username='qa'+role.replaceAll('_','')+Date.now();const email=username+'@example.test';const password=crypto.randomUUID()+'Aa1!';temp.push({email});
    const created=await request('/api/users','POST',{username,email,name:'Uji username sementara',role,password});assert.equal(created.status,201);const id=created.body.user.id;temp.at(-1).id=id;
    const signed=await request('/login','POST',{username:username.toUpperCase(),password},null);assert.equal(signed.status,200);assert(signed.body.session.access_token);assert.equal(signed.body.email,undefined);
    const login=makeClient();sessions.push(login);await login.auth.setSession(signed.body.session);
    const current=await login.rpc('client_link_current_admin');assert.equal(current.error,null);assert.equal(current.data.role,role);
    console.log(role+': nama pengguna unik, normalisasi huruf, sesi Auth dan peran lolos.');
    const bad=await request('/login','POST',{username,password:'wrong-pass'},null);assert.equal(bad.status,401);assert.equal(bad.body.session,undefined);assert.equal(bad.body.email,undefined);
    const changed=await request('/api/users/'+id,'PATCH',{username:username+'new',name:'Uji diperbarui',role});assert.equal(changed.status,200);
    assert.equal((await request('/login','POST',{username,password},null)).status,401);
    assert.equal((await request('/login','POST',{username:username+'new',password},null)).status,200);
    assert.equal((await request('/api/users/'+id,'PATCH',{active:false})).status,200);
    assert.equal((await request('/login','POST',{username:username+'new',password},null)).status,401);
    console.log(role+': password salah, alias lama dan akun nonaktif ditolak.');
  }
  const list=await request('/api/users');assert(list.body.users.some(u=>u.username==='admin'));assert(list.body.users.some(u=>u.username==='kepalasekolah'));
  const duplicate=await request('/api/users/'+temp[0].id,'PATCH',{username:'admin'});assert.equal(duplicate.status,409);
  const inactive=await request('/login','POST',{username:'kepalasekolah',password:'incorrect-preview'},null);assert.equal(inactive.status,401);
  assert.equal((await request('/api/users','GET',null,null)).status,401);
  console.log('Nama pengguna duplikat, akun kepala sekolah nonaktif, dan akses anonim ditolak.');
  const {chromium}=await import('file:///C:/Users/PC/AppData/Local/npm-cache/_npx/420ff84f11983ee5/node_modules/playwright/index.mjs');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const page=await browser.newPage();
    await page.route('http://localhost:3000/',async route=>{const response=await route.fetch();await route.fulfill({response,body:(await response.text()).replace('  finishLogin();','  autoVerifyAttendance=()=>false; finishLogin();')});});
    await page.goto('http://localhost:3000');await page.locator('#admin-login-email').waitFor({state:'visible'});
    assert.equal(await page.locator('#admin-login-email').getAttribute('type'),'text');
    // Test the actual form with an ephemeral linked admin rather than resetting
    // or learning the password of the real administrator.
    const qa=temp[0];const pw=crypto.randomUUID()+'Aa1!';const alias='qaform'+Date.now();
    await request('/api/users/'+qa.id,'PATCH',{active:true,username:alias,password:pw});
    await page.locator('#admin-login-email').fill(alias);await page.locator('#admin-login-password').fill(pw);await page.locator('.admin-login-submit').click();
    await page.locator('#backend-login-gate').waitFor({state:'detached',timeout:30000});
    await page.evaluate(()=>route52('akun'));await page.getByText('Nama pengguna',{exact:true}).first().waitFor();
    await page.getByRole('button',{name:'Atur',exact:true}).first().click();await page.locator('#account-form [name=username]').waitFor();
    assert.equal(await page.locator('#account-form button[type=submit]').isDisabled(),true);
    await page.locator('#account-form [name=username]').fill('changed-preview');assert.equal(await page.locator('#account-form button[type=submit]').isDisabled(),false);
    console.log('Form login lokal memakai username dan form ubah username berfungsi.');
    await page.evaluate(()=>{if(modal.open)modal.close();});await page.locator('header button[onclick="logoutUser()"]').click();await page.locator('#admin-login-email').waitFor({state:'visible'});
  }finally{await browser.close();}
}finally{
  for(const s of sessions)await s.auth.signOut({scope:'local'});
  await client.auth.signOut({scope:'local'});
  for(const item of temp){
    const account=(await db.query('select id,supabase_user_id from public.akun_pengguna where email=$1',[item.email])).rows[0];
    if(account){await db.query('delete from public.sesi_pengguna where user_id=$1',[account.id]);await db.query('delete from public.akun_pengguna where id=$1',[account.id]);if(account.supabase_user_id)await auth.auth.admin.deleteUser(account.supabase_user_id);}
  }
  await db.end();console.log('Akun pengujian dibersihkan; password akun asli tidak diubah.');
}
