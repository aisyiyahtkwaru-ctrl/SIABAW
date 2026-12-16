import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { cleanupTeacherPhotos, discoverUnusedPhotos, uploadWithPhotoLease } from './teacher-photo-cleanup.js';

// All database writes use an isolated, disposable schema. Storage is never deleted.
const client = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
const schema = `photo_cleanup_test_${Date.now()}`;
const prefix = '/api/teacher-photos/';
const object = n => `test-teacher/${String(n).repeat(64)}.jpeg`;
const rewrite = text => text.replaceAll('public.', `${schema}.`).replaceAll('storage.objects', `${schema}.storage_objects`);
const connection = { query: (text, params) => client.query(rewrite(text), params), release() {} };
const pool = { query: connection.query, connect: async () => connection };
await client.connect();
try {
  await client.query(`create schema ${schema}`);
  await connection.query(`create table public.guru(id text primary key,legacy_fields jsonb);
    create table public.cadangan_data_sekolah(id text primary key,payload jsonb);
    create table storage.objects(bucket_id text,name text,created_at timestamptz,updated_at timestamptz)`);
  const migration = await fs.readFile(new URL('../supabase/migrations/202612170001_teacher_photo_cleanup.sql', import.meta.url), 'utf8');
  await client.query(rewrite(migration));
  await connection.query('insert into public.guru values($1,$2)', ['test-teacher', { photo: prefix + object('a') }]);
  await connection.query('begin');
  await connection.query('update public.guru set legacy_fields=$1', [{ photo: prefix + object('b') }]);
  assert.equal((await connection.query('select * from public.antrean_pembersihan_foto_guru')).rowCount, 1);
  await connection.query('rollback');
  assert.equal((await connection.query('select * from public.antrean_pembersihan_foto_guru')).rowCount, 0);
  console.log('Rollback penyimpanan: foto lama tidak masuk antrean.');

  await connection.query('update public.guru set legacy_fields=$1', [{ photo: prefix + object('b') }]);
  await connection.query("update public.antrean_pembersihan_foto_guru set not_before=now()-interval '1 minute'");
  const removed = [];
  const result = await cleanupTeacherPhotos(pool, { remove: async name => removed.push(name) });
  assert.deepEqual(removed, [object('a')]);
  assert.equal(result.deleted, 1);
  console.log('Pergantian tersimpan: hanya foto lama dibersihkan.');

  await uploadWithPhotoLease(pool, async () => prefix + object('b'));
  const lease = (await connection.query('select not_before>now()+interval \'23 hours\' as protected from public.antrean_pembersihan_foto_guru')).rows[0];
  assert.equal(lease.protected, true);
  await connection.query("update public.antrean_pembersihan_foto_guru set not_before=now()-interval '1 minute'");
  assert.equal((await cleanupTeacherPhotos(pool, { remove: async () => assert.fail('Active photo deleted') })).retained, 1);
  console.log('Foto aktif dan unggahan baru terlindungi.');

  await connection.query('update public.guru set legacy_fields=legacy_fields');
  assert.equal((await connection.query('select * from public.antrean_pembersihan_foto_guru')).rowCount, 0);
  await assert.rejects(uploadWithPhotoLease(pool, async () => { throw Error('Upload failed'); }), /Upload failed/);
  assert.equal((await connection.query('select * from public.antrean_pembersihan_foto_guru')).rowCount, 0);
  console.log('Foto identik tidak diantrekan ulang; unggah gagal tidak membuat antrean.');

  await connection.query('insert into public.antrean_pembersihan_foto_guru(object_path,not_before) values($1,now())', [object('c')]);
  const failed = await cleanupTeacherPhotos(pool, { remove: async () => { throw Error('offline'); } });
  assert.equal(failed.failed, 1);
  const retry = (await connection.query('select attempts,not_before>now() as delayed from public.antrean_pembersihan_foto_guru')).rows[0];
  assert.equal(retry.attempts, 1);
  assert.equal(retry.delayed, true);
  await connection.query("update public.antrean_pembersihan_foto_guru set not_before=now()-interval '1 minute'");
  assert.equal((await cleanupTeacherPhotos(pool, { remove: async () => {} })).deleted, 1);
  console.log('Kegagalan Storage: antrean tetap tersimpan dan retry berhasil.');

  await connection.query('insert into public.cadangan_data_sekolah values($1,$2)', ['tk-aba', { people: [{ photo: prefix + object('d') }] }]);
  await connection.query('insert into public.antrean_pembersihan_foto_guru(object_path,not_before) values($1,now())', [object('d')]);
  assert.equal((await cleanupTeacherPhotos(pool, { remove: async () => assert.fail('Snapshot photo deleted') })).retained, 1);
  await connection.query("insert into storage.objects values('foto-guru',$1,now()-interval '2 days',now()-interval '2 days'),('foto-guru',$2,now(),now()),('other-bucket',$3,now(),now())", [object('e'),object('b'),object('f')]);
  assert.equal(await discoverUnusedPhotos(pool), 1);
  assert.equal((await cleanupTeacherPhotos(pool, { remove: async name => assert.equal(name, object('e')) })).deleted, 1);
  console.log('Penemuan file lama: foto referensi dan bucket lain tidak terhapus.');
  await connection.query('delete from public.guru where id=$1', ['test-teacher']);
  assert.equal((await connection.query('select object_path from public.antrean_pembersihan_foto_guru')).rows[0].object_path, object('b'));
  console.log('Penghapusan guru: foto yang ditinggalkan masuk antrean.');
  console.log('Semua pemeriksaan lolos; tidak ada foto produksi dihapus oleh pengujian.');
} finally {
  await client.query('rollback').catch(() => {});
  await client.query(`drop schema if exists ${schema} cascade`);
  await client.end();
}
