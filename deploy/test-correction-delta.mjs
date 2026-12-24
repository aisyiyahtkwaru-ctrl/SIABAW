import pg from '../server/node_modules/pg/lib/index.js';

const db = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  await db.query('begin');
  const { rows } = await db.query("select payload,revision from public.cadangan_data_sekolah where id='tk-aba' for update");
  const base = rows[0].payload;
  const next = structuredClone(base);
  next.corrections5 ??= [];
  const marker = `correction-delta-test-${Date.now()}`;
  const correction = { id: next.people[0].id, unit: 'TK', date: '2026-12-24', reason: marker, before: {}, at: new Date().toISOString() };
  next.corrections5.push(correction);
  const saved = await db.query('select payload,revision from public.simpan_perubahan_relasi($1::jsonb,$2::jsonb,$3::bigint,$4::text)', [base, next, Number(rows[0].revision), 'correction-delta-rollback-test']);
  const record = await db.query('select reason,source_record from public.koreksi_absensi where reason=$1', [marker]);
  if (!record.rowCount || record.rows[0].source_record.reason !== marker || saved.rows[0].payload.corrections5.at(-1).reason !== marker) throw Error('Correction round-trip failed');
  await db.query('rollback');
  console.log('Correction delta round-trip passed; test transaction rolled back.');
} catch (error) {
  await db.query('rollback').catch(() => {});
  throw error;
} finally {
  await db.end();
}
