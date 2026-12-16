import fs from 'node:fs/promises';
import pg from 'pg';
import { ensurePhotoBucket, externalizeTeacherPhotos } from './teacher-photos.js';

// Provision credentials locally without printing them or exposing them to the browser.
const envPath = new URL('./.env', import.meta.url);
const reference = new URL(process.env.SUPABASE_DATABASE_URL).username.split('.')[1];
process.env.SUPABASE_URL ||= `https://${reference}.supabase.co`;
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  const text = await fs.readFile(new URL('../tokensupebase_tk.txt', import.meta.url), 'utf8');
  const token = text.match(/sbp_[a-zA-Z0-9]+/)?.[0];
  if (!token) throw Error('Token pengelolaan Supabase tidak tersedia.');
  const response = await fetch(`https://api.supabase.com/v1/projects/${reference}/api-keys`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(`Tidak dapat menyiapkan Storage (${response.status}).`);
  const keys = await response.json();
  process.env.SUPABASE_SERVICE_ROLE_KEY = keys.find(k => k.name === 'service_role')?.api_key;
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) throw Error('Kunci Storage tidak tersedia.');
}
let env = await fs.readFile(envPath, 'utf8');
for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
  const line = `${name}=${process.env[name]}`;
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  env = pattern.test(env) ? env.replace(pattern, () => line) : env.trimEnd() + '\n' + line + '\n';
}
await fs.writeFile(envPath, env);
await ensurePhotoBucket();
const client = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query('begin');
  const snapshot = (await client.query("select revision from public.cadangan_data_sekolah where id='tk-aba' for update")).rows[0];
  const base = (await client.query('select public.export_relational_school_data() as payload')).rows[0].payload;
  const migrated = base.people.filter(g => g.photo?.startsWith('data:')).length;
  const next = await externalizeTeacherPhotos(base);
  if (migrated) await client.query('select * from public.simpan_perubahan_relasi($1::jsonb,$2::jsonb,$3::bigint,$4::text)', [JSON.stringify(base), JSON.stringify(next), Number(snapshot.revision), 'Migrasi foto profil ke Supabase Storage']);
  const state = (await client.query("select payload=public.export_relational_school_data() as consistent from public.cadangan_data_sekolah where id='tk-aba'")).rows[0];
  if (!state.consistent) throw Error('Snapshot foto tidak konsisten.');
  await client.query('commit');
  console.log(JSON.stringify({ bucket: 'foto-guru', private: true, migratedPhotos: migrated, snapshotConsistent: true }));
} catch (error) {
  await client.query('rollback');
  throw error;
} finally { await client.end(); }
