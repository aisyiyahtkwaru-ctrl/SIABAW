import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const email = process.env.TK_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.TK_ADMIN_PASSWORD;
const required = ['SUPABASE_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) throw new Error(`Konfigurasi server belum lengkap: ${missing.join(', ')}`);
if (!email || !password) throw new Error('TK_ADMIN_EMAIL dan TK_ADMIN_PASSWORD harus diisi hanya di environment proses ini.');

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });

async function findUser() {
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const user = data.users.find((item) => item.email?.toLowerCase() === email);
    if (user) return user;
    if (data.users.length < 1000) return null;
  }
  return null;
}

try {
  const { rows } = await pool.query("select id, email, role from public.akun_pengguna where lower(email)=lower($1) and active and role in ('admin','kepala_sekolah')", [email]);
  if (!rows[0]) throw new Error('Akun admin sekolah dengan email tersebut tidak ditemukan di aplikasi.');
  let user = await findUser();
  if (user) {
    const { data, error } = await admin.auth.admin.updateUserById(user.id, { password, email_confirm: true });
    if (error) throw error;
    user = data.user;
  } else {
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    user = data.user;
  }
  await pool.query('update public.akun_pengguna set supabase_user_id=$2, updated_at=now() where id=$1 and (supabase_user_id is null or supabase_user_id=$2)', [rows[0].id, user.id]);
  console.log(JSON.stringify({ linked: true, role: rows[0].role }));
} finally {
  await pool.end();
}
