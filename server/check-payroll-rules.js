import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
try {
  const { rows } = await pool.query('select public.export_relational_school_data() as payload');
  const payload = rows[0].payload;
  const labels = { late: 'Terlambat', alpa: 'Alpa', sick: 'Sakit', early: 'Pulang awal', missing: 'Tidak check-out', permit: 'Izin' };
  const latest = [...(payload.policies55 || [])].sort((a, b) => b.month.localeCompare(a.month))[0];
  const rates = payload.rates || {};
  const rules = Object.entries(labels).map(([key, label]) => {
    const rule = latest?.rules?.[key] || ((key === 'late' || key === 'alpa') && rates.enabled !== false && Number(rates[key] || 0) > 0
      ? { mode: 'Per kejadian', rate: Number(rates[key]) }
      : { mode: 'Tanpa potongan', rate: 0 });
    return { category: label, status: rule.mode || 'Belum ditentukan', amount: Number(rule.rate || 0) };
  });
  console.log(JSON.stringify({ latestPolicyMonth: latest?.month || null, rules }));
} finally {
  await pool.end();
}
