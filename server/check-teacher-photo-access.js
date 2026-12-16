import assert from 'node:assert/strict';
import pg from 'pg';
import { createTeacherPhotoLoader } from '../tk-guru-mobile/teacher-photo.js';

const client = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
let previewPhotoUrl = '';
await client.connect();
try {
  const { rows: teachers } = await client.query(`select a.supabase_user_id, a.teacher_id,
    g.legacy_fields->>'photo' as photo from public.akun_pengguna a join public.guru g on g.id=a.teacher_id
    where a.active and a.role='guru' and a.supabase_user_id is not null`);
  let checked = 0, photos = 0;
  for (const teacher of teachers) {
    await client.query('begin');
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [teacher.supabase_user_id]);
    await client.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub:teacher.supabase_user_id, role:'authenticated' })]);
    await client.query('set local role authenticated');
    const { rows } = await client.query('select public.client_teacher_photo() as photo');
    const expected = teacher.photo?.startsWith('/api/teacher-photos/') ? teacher.photo.slice('/api/teacher-photos/'.length) : null;
    assert.equal(rows[0].photo, expected);
    const visible = await client.query("select name from storage.objects where bucket_id='foto-guru'");
    assert(visible.rows.every(row => row.name === expected), 'Guru dapat membaca foto akun lain');
    if (expected) {
      assert(visible.rows.some(row => row.name === expected), 'Foto aktif tidak ada atau tidak dapat dibaca');
      photos++;
    }
    checked++;
    await client.query('rollback');
  }
  await client.query('begin');
  await client.query('set local role anon');
  await assert.rejects(client.query('select public.client_teacher_photo()'), /permission denied/);
  await client.query('rollback');
  console.log(JSON.stringify({ teacherAccountsChecked:checked, activePhotosReadable:photos, otherTeacherPhotosBlocked:true, anonymousBlocked:true }));

  // Verify one actual private Storage object without printing its URL or credentials.
  const withPhoto = teachers.find(t => t.photo?.startsWith('/api/teacher-photos/'));
  if (withPhoto) {
    const object = withPhoto.photo.slice('/api/teacher-photos/'.length);
    const response = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/sign/foto-guru/${object}`, {
      method:'POST', headers:{ apikey:process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization:`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type':'application/json' },
      body:JSON.stringify({expiresIn:60}), signal:AbortSignal.timeout(15000),
    });
    assert.equal(response.ok,true,'Pembuatan URL foto gagal');
    const signed = await response.json();
    previewPhotoUrl = `${process.env.SUPABASE_URL}/storage/v1${signed.signedURL}`;
    const image = await fetch(previewPhotoUrl, {signal:AbortSignal.timeout(15000)});
    assert.equal(image.ok,true,'Foto tidak dapat diunduh');
    assert(image.headers.get('content-type')?.startsWith('image/'));
    console.log('Foto aktif di Storage terverifikasi tersedia dan dapat dimuat melalui URL sementara.');
  }
} finally {
  await client.query('rollback').catch(()=>{});
  await client.end();
}

let now=0, object=`g1/${'a'.repeat(64)}.jpeg`, signs=0, fail=false;
const loader=createTeacherPhotoLoader({
  rpc:async()=>fail ? {error:Error('offline')} : {data:object},
  storage:{from:bucket=>{assert.equal(bucket,'foto-guru');return {createSignedUrl:async path=>{signs++;return {data:{signedUrl:`https://example.test/${path}?version=${signs}`}}}}}},
},{now:()=>now});
const first=await loader.load('g1');
assert(first);
assert.equal(await loader.load('g1'),first);
assert.equal(signs,1);
object=`g1/${'b'.repeat(64)}.jpeg`;
assert.notEqual(await loader.load('g1'),first);
now=3400_000;
await loader.load('g1');assert.equal(signs,3);
fail=true;assert(await loader.load('g1'));
assert.equal(await loader.load('g2'),'');
loader.clear();assert.equal(await loader.load('g1'),'');
fail=false;object=null;assert.equal(await loader.load('g1'),'');
console.log('Cache, pergantian foto, pembaruan URL, jaringan gagal, dan pergantian akun lolos.');

if (previewPhotoUrl && process.argv.includes('--browser')) {
  const { chromium } = await import('file:///C:/Users/PC/AppData/Local/npm-cache/_npx/420ff84f11983ee5/node_modules/playwright/index.mjs');
  const browser = await chromium.launch({ channel:'msedge', headless:true });
  try {
    const page = await browser.newPage({ viewport:{width:375,height:812} });
    await page.route('**/app.js*', async route => {
      const response = await route.fetch();
      await route.fulfill({response,body:(await response.text())+`
        window.previewProfilePhoto = photo => {
          user = {name:'Guru Pratinjau',teacherId:'preview'};
          resolvedTeacherPhoto = photo;
          attendance = {schoolDate:'2026-12-17',records:[],teacher:{units:['TK']}};
          payroll = {visible:false};tab='home';render();
        };
      `});
    });
    await page.goto('http://localhost:5173');
    await page.waitForFunction(()=>typeof window.previewProfilePhoto==='function');
    await page.locator('.login-screen').waitFor();
    await page.evaluate(photo=>window.previewProfilePhoto(photo),previewPhotoUrl);
    const avatar = page.locator('.teacher-avatar img');
    await avatar.waitFor();
    await avatar.evaluate(img=>img.decode());
    assert(await avatar.evaluate(img=>img.complete&&img.naturalWidth>0));
    assert.equal(await page.locator('.teacher-avatar span').evaluate(e=>getComputedStyle(e).display),'none');
    console.log('Browser ponsel: foto asli berhasil dimuat dalam avatar beranda aplikasi guru.');
  } finally { await browser.close(); }
}
