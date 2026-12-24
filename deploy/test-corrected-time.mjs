import pg from '../server/node_modules/pg/lib/index.js';

const db = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  await db.query('begin');
  const { rows } = await db.query("select payload,revision from public.cadangan_data_sekolah where id='tk-aba' for update");
  const base = rows[0].payload;
  const next = structuredClone(base);
  const teacherId = next.people[0].id;
  const day = '2026-12-24';
  const key = `${teacherId}|TK`;
  next.attendance5[day] ??= {};
  const current = next.attendance5[day][key] || { status: 'Terlambat', masuk: '07:15', pulang: '11:30', ket: '', verified: true };
  next.attendance5[day][key] = { ...current, status: 'Terlambat', masuk: '07:12', pulang: '11:20', verified: false, correctionPending: true };
  next.corrections5 ??= [];
  const marker = `corrected-time-test-${Date.now()}`;
  next.corrections5.push({ id: teacherId, unit: 'TK', date: day, reason: marker, before: current, at: new Date().toISOString() });
  const saved = await db.query('select payload,revision from public.simpan_perubahan_relasi($1::jsonb,$2::jsonb,$3::bigint,$4::text)', [base, next, Number(rows[0].revision), 'corrected-time-rollback-test']);
  const record = saved.rows[0].payload.attendance5[day][key];
  if (record.masuk !== '07:12' || record.pulang !== '11:20' || !record.correctionPending) throw Error(`Historical time was not preserved: ${JSON.stringify(record)}`);
  const correction = await db.query('select reason from public.koreksi_absensi where reason=$1', [marker]);
  if (!correction.rowCount) throw Error('Correction reason was not persisted');
  await db.query('rollback');
  console.log('Historical correction time and reason round-trip passed; transaction rolled back.');
} catch (error) {
  await db.query('rollback').catch(() => {});
  throw error;
} finally {
  await db.end();
}
