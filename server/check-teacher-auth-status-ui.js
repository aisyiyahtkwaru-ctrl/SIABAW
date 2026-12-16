import assert from 'node:assert/strict';
import pg from 'pg';
import { getTeacherAuthStatus } from './teacher-auth-sync.js';

const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await db.connect();
let status;
try {
  status=await getTeacherAuthStatus(db);
  const accounts=(await db.query("select role,supabase_user_id from public.akun_pengguna where active and supabase_user_id is not null")).rows;
  for(const account of accounts){
    await db.query('begin');
    await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",[account.supabase_user_id,JSON.stringify({sub:account.supabase_user_id,role:'authenticated'})]);
    await db.query('set local role authenticated');
    if(account.role==='guru'){
      await assert.rejects(db.query('select public.client_teacher_account_sync_status()'),/Akses admin diperlukan/);
    }else{
      const result=(await db.query('select public.client_teacher_account_sync_status() as result')).rows[0].result;
      assert.deepEqual(result,status);
    }
    await db.query('rollback');
  }
  console.log('RPC status: admin dapat membaca, guru ditolak.');
}finally{await db.query('rollback').catch(()=>{});await db.end();}

const {chromium}=await import('file:///C:/Users/PC/AppData/Local/npm-cache/_npx/420ff84f11983ee5/node_modules/playwright/index.mjs');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://localhost:3000');
  await page.locator('#admin-login-email').waitFor({state:'visible'});
  await page.evaluate(status=>{
    document.querySelector('#backend-login-gate').remove();document.documentElement.style.visibility='';
    schoolRepository.user={id:'preview',name:'Preview',role:'admin'};
    schoolRepository.managedUsers=[];
    schoolRepository.supabase={rpc:async()=>({data:status,error:null})};
    route52('akun');
  },status);
  await page.locator('.teacher-auth-status-row').first().waitFor();
  assert.equal(await page.locator('.teacher-auth-state[data-state="synced"]').count(),status.ready);
  assert.equal(await page.locator('.teacher-auth-state[data-state="incomplete"]').count(),status.incomplete);
  for(const width of [1440,768,375]){
    await page.setViewportSize({width,height:900});
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{db.settings.theme=theme;render();},theme);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      console.log(`${width}px ${theme}: status akun terbaca tanpa overflow.`);
    }
  }
  await page.getByRole('button',{name:'Perbarui status akun guru'}).click();
  await page.locator('.teacher-auth-status-row').first().waitFor();
  assert.deepEqual(errors,[]);
  console.log('Status aktual, tombol perbarui, dan tampilan ponsel lolos.');
}finally{await browser.close();}
