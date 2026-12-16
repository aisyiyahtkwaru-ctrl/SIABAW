import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
try {
  const { rows } = await pool.query(`
    select role,
      count(*)::int as active_accounts,
      count(*) filter (where supabase_user_id is not null)::int as linked_accounts
    from public.akun_pengguna
    where active
    group by role
    order by role
  `);
  const { rows: rpcRows } = await pool.query(`
    select exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='client_teacher_early_leave_request'
        and pg_get_function_identity_arguments(p.oid)='p_unit text, p_date date, p_time time without time zone, p_note text'
    ) as early_leave_rpc_ready
  `);
  console.log(JSON.stringify({ accounts: rows, earlyLeaveRpcReady: rpcRows[0].early_leave_rpc_ready }));
} finally {
  await pool.end();
}
