import fs from 'node:fs/promises';
import pg from '../server/node_modules/pg/lib/index.js';

const db = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  await db.query('begin');
  await db.query(await fs.readFile(new URL('../supabase/migrations/202612240003_allow_corrected_attendance_time.sql', import.meta.url), 'utf8'));
  const { rows } = await db.query("select pg_get_functiondef('public.simpan_perubahan_relasi(jsonb,jsonb,bigint,text)'::regprocedure) as definition");
  if (!rows[0].definition.includes("coalesce((v_new->>'correctionPending')::boolean,false) is not true")) throw Error('Correction time exception is missing');
  await db.query('rollback');
  console.log('Correction timestamp migration dry-run passed; transaction rolled back.');
} catch (error) {
  await db.query('rollback').catch(() => {});
  throw error;
} finally {
  await db.end();
}
