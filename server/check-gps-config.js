import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
try {
  const { rows } = await pool.query("select settings->'gps' as gps from public.pengaturan_sekolah where school_id='tk-aba'");
  for (const unit of ['TK', 'PAUD']) {
    const gps = rows[0]?.gps?.[unit] || {};
    console.log(JSON.stringify({
      unit,
      enabled: gps.enabled === true,
      namePresent: Boolean(gps.name?.trim()),
      coordinatesPresent: Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude),
      radiusMeters: Number.isFinite(gps.radiusMeters) ? gps.radiusMeters : null,
    }));
  }
} finally {
  await pool.end();
}
