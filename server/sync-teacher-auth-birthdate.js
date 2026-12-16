import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { normalizeBirth, normalizePhone } from './teacher-accounts.js';

const required = ['SUPABASE_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_PUBLISHABLE_KEY'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) throw new Error(`Konfigurasi belum lengkap: ${missing.join(', ')}`);

const db = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 1 });
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

try {
  const { rows } = await db.query(`
    select a.id,a.teacher_id,a.login_id,a.supabase_user_id,g.legacy_fields->>'birth' as birth
    from public.akun_pengguna a join public.guru g on g.id=a.teacher_id
    where a.role='guru' and a.active and g.status='Aktif' and not g.archived
      and a.supabase_user_id is not null
    order by a.created_at
    limit 1
  `);
  const teacher = rows[0];
  if (!teacher) throw new Error('Akun guru Auth tertaut tidak ditemukan.');
  const birth = normalizeBirth(teacher.birth);
  const phone = normalizePhone(teacher.login_id);
  if (!birth || !phone) throw new Error('Tanggal lahir atau nomor WhatsApp guru belum lengkap.');
  const email = `guru.${phone}@tk-aba.local`;
  const password = birth.replaceAll('-', '');

  const { data: updated, error: updateError } = await admin.auth.admin.updateUserById(teacher.supabase_user_id, { email, email_confirm: true, password });
  if (updateError) throw updateError;

  await db.query(`update public.akun_pengguna set email=$2,must_change_password=false,updated_at=now() where id=$1`, [teacher.id, email]);

  const { data: session, error: loginError } = await client.auth.signInWithPassword({ email, password });
  if (loginError) throw loginError;
  await client.auth.signOut();
  console.log(JSON.stringify({ teacherAuthReady: true, loginVerified: Boolean(session.user?.id), passwordChangeRequired: false }));
} finally {
  await db.end();
}
