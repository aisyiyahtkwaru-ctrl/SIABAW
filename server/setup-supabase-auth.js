import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { fileURLToPath } from 'node:url';
import { normalizeBirth } from './teacher-accounts.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrationPaths = [
  path.join(root, 'supabase', 'migrations', '202612150001_supabase_auth_client_access.sql'),
  path.join(root, 'supabase', 'migrations', '202612150002_guru_absensi_gps.sql'),
  path.join(root, 'supabase', 'migrations', '202612150003_teacher_early_leave_request.sql'),
  path.join(root, 'supabase', 'migrations', '202612150004_teacher_birthdate_login.sql'),
];
const required = ['SUPABASE_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) throw new Error(`Konfigurasi server belum lengkap: ${missing.join(', ')}`);

const pool = new pg.Pool({
  connectionString: process.env.SUPABASE_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 2,
});
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function findAuthUser(email) {
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const found = data.users.find((user) => user.email?.toLowerCase() === email.toLowerCase());
    if (found) return found;
    if (data.users.length < 1000) break;
  }
  return null;
}

async function ensureAuthUser(email, password, resetExistingPassword = false) {
  const existing = await findAuthUser(email);
  if (existing) {
    if (!resetExistingPassword) return { user: existing, created: false };
    const { data, error } = await admin.auth.admin.updateUserById(existing.id, { password, email_confirm: true });
    if (error) throw error;
    return { user: data.user, created: false };
  }
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  return { user: data.user, created: true };
}

async function main() {
  const client = await pool.connect();
  let created = 0;
  let linked = 0;
  let skipped = 0;
  try {
    for (const migrationPath of migrationPaths) {
      const migration = await fs.readFile(migrationPath, 'utf8');
      await client.query(migration);
    }
    console.log('Supabase Auth and teacher attendance RPC migrations applied.');

    const { rows: accounts } = await client.query(`select id,email,role,teacher_id,login_id from public.akun_pengguna where active order by role,email`);
    const { rows: teachers } = await client.query(`select id,legacy_fields->>'birth' as birth from public.guru where status='Aktif' and not archived`);
    const births = new Map(teachers.map((row) => [row.id, normalizeBirth(row.birth)]));

    for (const account of accounts) {
      let email = account.email;
      let password = null;
      if (account.role === 'guru') {
        const birth = births.get(account.teacher_id);
        if (!account.login_id || !birth) {
          skipped++;
          continue;
        }
        email = `guru.${account.login_id}@tk-aba.local`;
        password = birth.replaceAll('-', '');
      } else if (account.email?.toLowerCase() === process.env.APP_ADMIN_EMAIL?.trim().toLowerCase() && process.env.APP_ADMIN_PASSWORD) {
        password = process.env.APP_ADMIN_PASSWORD;
      }

      if (!password) {
        const existing = await findAuthUser(email);
        if (!existing) {
          skipped++;
          continue;
        }
        await client.query('update public.akun_pengguna set supabase_user_id=$2, updated_at=now() where id=$1 and (supabase_user_id is null or supabase_user_id=$2)', [account.id, existing.id]);
        linked++;
        continue;
      }

      const result = await ensureAuthUser(email, password, account.role === 'guru');
      if (result.created) created++;
      await client.query('update public.akun_pengguna set supabase_user_id=$2, updated_at=now() where id=$1 and (supabase_user_id is null or supabase_user_id=$2)', [account.id, result.user.id]);
      linked++;
    }
    console.log(JSON.stringify({ migration: 'applied', authUsersCreated: created, accountsLinked: linked, accountsSkipped: skipped }));
  } catch (error) {
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message + (error.position ? ` (SQL position ${error.position})` : ''));
  process.exitCode = 1;
});
