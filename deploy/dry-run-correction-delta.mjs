import fs from 'node:fs/promises';
import pg from '../server/node_modules/pg/lib/index.js';

const db = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  await db.query('begin');
  const migration = await fs.readFile(new URL('../supabase/migrations/202612240002_delta_koreksi_absensi.sql', import.meta.url), 'utf8');
  await db.query(migration);
  const { rows } = await db.query("select pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure) as definition");
  if (!rows[0].definition.includes('Correction history is append-only')) throw Error('Correction delta mapper is missing');
  await db.query('rollback');
  console.log('Correction migration dry-run passed; transaction rolled back.');
} catch (error) {
  await db.query('rollback').catch(() => {});
  throw error;
} finally {
  await db.end();
}
