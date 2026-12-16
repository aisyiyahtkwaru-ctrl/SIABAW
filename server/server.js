import crypto from 'node:crypto';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import argon2 from 'argon2';
import { externalizeTeacherPhotos, readTeacherPhoto, storeTeacherPhoto } from './teacher-photos.js';
import { startTeacherPhotoCleanup, uploadWithPhotoLease } from './teacher-photo-cleanup.js';
import { startTeacherAuthSync, getTeacherAuthStatus } from './teacher-auth-sync.js';
import { evaluateGps, validateGpsSettings } from './gps-attendance.js';
import { initialTeacherLoginDescription, normalizeBirth, normalizePhone } from './teacher-accounts.js';
import { getTeacherAttendance, getTeacherPayroll } from './teacher-mobile-data.js';

const required = ['SUPABASE_DATABASE_URL'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}

const app = express();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const databaseConfigured = Boolean(process.env.SUPABASE_DATABASE_URL && !process.env.SUPABASE_DATABASE_URL.includes('<'));
const pool = databaseConfigured ? new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30_000 }) : null;
const sessions = new Map();
const SESSION_MS = 8 * 60 * 60 * 1000;
const loginLimiter = new Map();
let relationalMode = false;
let teacherAuthWorker = null;

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, crossOriginOpenerPolicy: false }));
app.use(express.json({ limit: '10mb', strict: true }));

const mobileOrigins = (process.env.MOBILE_APP_ORIGINS || 'https://localhost,capacitor://localhost,http://localhost')
  .split(',').map(value => value.trim()).filter(Boolean);
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && mobileOrigins.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS' && origin && mobileOrigins.includes(origin)) return res.status(204).end();
  next();
});

function safeEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getSession(req) {
  const token = req.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ||
    req.get('cookie')?.match(/(?:^|;\s*)tk_aba_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  return token ? { token } : null;
}

function cookieOptions() {
  return { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: SESSION_MS };
}

async function requireSession(req, res, next) {
  try {
    const session = getSession(req);
    if (!session) return res.status(401).json({ error: 'Silakan masuk kembali.' });
    const tokenHash = crypto.createHash('sha256').update(session.token).digest('hex');
    const { rows } = await pool.query(`select s.user_id, u.email, u.display_name as name, u.role, u.teacher_id, u.must_change_password, s.expires_at
      from public.sesi_pengguna s join public.akun_pengguna u on u.id=s.user_id
      where s.token_hash=$1 and s.expires_at>now() and u.active`, [tokenHash]);
    if (!rows[0]) {
      sessions.delete(session.token);
      return res.status(401).json({ error: 'Sesi telah berakhir. Silakan masuk kembali.' });
    }
    req.session = { token: session.token, userId: rows[0].user_id, teacherId: rows[0].teacher_id, mustChangePassword: rows[0].must_change_password, email: rows[0].email, name: rows[0].name, role: rows[0].role, expiresAt: new Date(rows[0].expires_at).getTime() };
  } catch (error) {
    return res.status(503).json({ error: 'Tidak dapat memeriksa sesi. Periksa koneksi database.', detail: error.message });
  }
  next();
}

function requireUserManager(req, res, next) {
  if (!['admin', 'kepala_sekolah'].includes(req.session?.role)) return res.status(403).json({ error: 'Akses hanya untuk Admin atau Kepala Sekolah.' });
  next();
}

function requireTeacher(req, res, next) {
  if (req.session?.role !== 'guru' || !req.session.teacherId) return res.status(403).json({ error: 'Endpoint ini khusus akun guru.' });
  if (req.session.mustChangePassword && !req.path.endsWith('/change-password')) return res.status(403).json({ error: 'Ganti password awal sebelum melanjutkan.', code: 'PASSWORD_CHANGE_REQUIRED' });
  next();
}

function sameOrigin(req, res, next) {
  const configured = process.env.APP_ORIGIN;
  const origin = req.get('origin');
  let allowed = !origin || !configured || origin === configured || mobileOrigins.includes(origin);
  if (origin && configured && !allowed) {
    try {
      const requestOrigin = new URL(origin);
      const configuredOrigin = new URL(configured);
      const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
      allowed = loopbackHosts.has(requestOrigin.hostname) && loopbackHosts.has(configuredOrigin.hostname) &&
        requestOrigin.protocol === configuredOrigin.protocol && requestOrigin.port === configuredOrigin.port;
    } catch {}
  }
  if (!allowed) return res.status(403).json({ error: 'Origin tidak diizinkan.' });
  next();
}

function sessionResponse(user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, email: user.email, name: user.name, role: user.role, expiresAt: Date.now() + SESSION_MS });
  return pool.query('insert into public.sesi_pengguna(token_hash,user_id,expires_at) values($1,$2,now()+$3::interval)', [crypto.createHash('sha256').update(token).digest('hex'), user.id, `${SESSION_MS} milliseconds`])
    .then(() => ({ token, expiresIn: SESSION_MS / 1000, user: { id: user.id, teacherId: user.teacherId || null, email: user.email, name: user.name, role: user.role, mustChangePassword: Boolean(user.mustChangePassword) } }));
}

function failedLogin(req) {
  const now = Date.now();
  const key = req.ip;
  const record = loginLimiter.get(key);
  if (!record || record.resetAt <= now) return { allowed: true, remaining: 5 };
  return { allowed: record.count < 5, remaining: Math.max(0, 5 - record.count), retryAfter: Math.ceil((record.resetAt - now) / 1000) };
}

function markFailedLogin(req) {
  const now = Date.now();
  const record = loginLimiter.get(req.ip);
  if (!record || record.resetAt <= now) loginLimiter.set(req.ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
  else record.count++;
}

async function initializeInitialAdmin() {
  if (!databaseConfigured || !process.env.APP_ADMIN_EMAIL || !process.env.APP_ADMIN_PASSWORD) return;
  try {
    const result = await pool.query('select count(*)::int as count from public.akun_pengguna');
    if (result.rows[0].count !== 0) return;
    const email = process.env.APP_ADMIN_EMAIL.trim().toLowerCase();
    const name = process.env.APP_ADMIN_NAME?.trim() || 'Admin TK ABA';
    const passwordHash = await argon2.hash(process.env.APP_ADMIN_PASSWORD, { type: argon2.argon2id });
    await pool.query(`insert into public.akun_pengguna(email, display_name, role, password_hash)
      select $1, $2, 'admin', $3
      where not exists (select 1 from public.akun_pengguna)`, [email, name, passwordHash]);
    console.log('Initial administrator migrated into the app_users table.');
  } catch (error) {
    console.error('Initial account migration failed:', error.message);
  }
}

async function refreshRepositoryMode() {
  if (!databaseConfigured) return false;
  try {
    const { rows } = await pool.query("select exists(select 1 from public.pengaturan_sekolah where school_id='tk-aba') as ready");
    relationalMode = rows[0].ready;
  } catch { relationalMode = false; }
  return relationalMode;
}

app.get('/api/health', async (_req, res) => {
  const ready = await refreshRepositoryMode();
  res.json({ ok: true, authEnabled: databaseConfigured, supabaseConfigured: databaseConfigured, relationalReady: ready });
});

app.post('/api/auth/login', sameOrigin, async (req, res) => {
  if (!databaseConfigured) return res.status(503).json({ error: 'Database belum dikonfigurasi.' });
  const limit = failedLogin(req);
  if (!limit.allowed) return res.status(429).set('Retry-After', String(limit.retryAfter)).json({ error: 'Terlalu banyak percobaan login. Coba lagi setelah 15 menit.' });
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 || password.length > 1024) { markFailedLogin(req); return res.status(401).json({ error: 'Email atau password salah.' }); }
  try {
    const { rows } = await pool.query('select id, email, display_name, role, password_hash, active, teacher_id, must_change_password from public.akun_pengguna where lower(email) = lower($1)', [email.trim()]);
    const user = rows[0];
    const matched = user ? await argon2.verify(user.password_hash, password).catch(() => false) : false;
    if (!user || !user.active || !matched) { markFailedLogin(req); return res.status(401).json({ error: 'Email atau password salah.' }); }
    loginLimiter.delete(req.ip);
    const result = await sessionResponse({ id: user.id, teacherId: user.teacher_id, mustChangePassword: user.must_change_password, email: user.email, name: user.display_name, role: user.role });
    return res.cookie('tk_aba_session', result.token, cookieOptions()).set('Cache-Control', 'no-store').json({ expiresIn: result.expiresIn, user: result.user });
  } catch (error) {
    if (error.code === '42P01') return res.status(503).json({ error: 'Tabel akun belum dibuat. Jalankan migrasi akun Supabase.' });
    return res.status(502).json({ error: 'Gagal memverifikasi akun.', detail: error.message });
  }
});

app.post('/api/auth/supabase-session', sameOrigin, async (req, res) => {
  if (!databaseConfigured || !process.env.SUPABASE_URL || !process.env.SUPABASE_PUBLISHABLE_KEY) {
    return res.status(503).json({ error: 'Login admin tambahan belum dikonfigurasi.' });
  }
  const accessToken = req.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!accessToken || accessToken.length > 8192) return res.status(401).json({ error: 'Sesi Supabase tidak ditemukan.' });
  try {
    const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return res.status(401).json({ error: 'Sesi Supabase tidak valid atau sudah berakhir.' });
    const authUser = await response.json();
    if (!authUser?.id || !authUser.email_confirmed_at) return res.status(403).json({ error: 'Akun Supabase Auth belum terverifikasi.' });
    const { rows } = await pool.query(`select id,email,display_name,role,teacher_id,must_change_password
      from public.akun_pengguna where supabase_user_id=$1 and active and role in ('admin','kepala_sekolah')`, [authUser.id]);
    if (!rows[0]) return res.status(403).json({ error: 'Akun Auth tidak tertaut ke Admin/Kepala Sekolah aktif.' });
    const account = rows[0];
    const result = await sessionResponse({ id: account.id, teacherId: account.teacher_id, mustChangePassword: account.must_change_password, email: account.email, name: account.display_name, role: account.role });
    return res.cookie('tk_aba_session', result.token, cookieOptions()).set('Cache-Control', 'no-store').json({ expiresIn: result.expiresIn, user: result.user });
  } catch (error) {
    return res.status(503).json({ error: 'Sesi Supabase belum dapat ditautkan ke fungsi administrasi.', detail: error.message });
  }
});

app.post('/api/auth/logout', sameOrigin, requireSession, async (req, res) => {
  sessions.delete(req.session.token);
  await pool.query('delete from public.sesi_pengguna where token_hash=$1', [crypto.createHash('sha256').update(req.session.token).digest('hex')]);
  res.clearCookie('tk_aba_session', cookieOptions()).status(204).end();
});

app.get('/api/auth/me', sameOrigin, requireSession, requireUserManager, (req, res) => res.set('Cache-Control', 'no-store').json({ user: { id: req.session.userId, email: req.session.email, name: req.session.name, role: req.session.role } }));

app.post('/api/mobile/auth/login', sameOrigin, async (req, res) => {
  if (!databaseConfigured) return res.status(503).json({ error: 'Database belum dikonfigurasi.' });
  const limit = failedLogin(req);
  if (!limit.allowed) return res.status(429).set('Retry-After', String(limit.retryAfter)).json({ error: 'Terlalu banyak percobaan login. Coba lagi setelah 15 menit.' });
  const loginId = normalizePhone(req.body?.phone);
  const password = req.body?.password;
  if (!loginId || typeof password !== 'string' || password.length > 1024) { markFailedLogin(req); return res.status(401).json({ error: 'Nomor WhatsApp atau password salah.' }); }
  try {
    const { rows } = await pool.query(`select id,email,display_name,role,password_hash,active,teacher_id,must_change_password
      from public.akun_pengguna where lower(login_id)=lower($1) and role='guru'`, [loginId]);
    const user = rows[0];
    const matched = user ? await argon2.verify(user.password_hash, password).catch(() => false) : false;
    if (!user || !user.active || !matched) { markFailedLogin(req); return res.status(401).json({ error: 'Nomor WhatsApp atau password salah.' }); }
    loginLimiter.delete(req.ip);
    const result = await sessionResponse({ id: user.id, teacherId: user.teacher_id, email: user.email, name: user.display_name, role: user.role, mustChangePassword: user.must_change_password });
    return res.cookie('tk_aba_session', result.token, cookieOptions()).set('Cache-Control', 'no-store').json({ accessToken: result.token, expiresIn: result.expiresIn, user: result.user, passwordPolicy: initialTeacherLoginDescription() });
  } catch (error) { res.status(502).json({ error: 'Gagal memverifikasi akun guru.', detail: error.message }); }
});

app.post('/api/mobile/auth/change-password', sameOrigin, requireSession, requireTeacher, async (req, res) => {
  const password = req.body?.password;
  if (typeof password !== 'string' || password.length < 10 || password.length > 1024) return res.status(400).json({ error: 'Password baru minimal 10 karakter.' });
  try {
    const hash = await argon2.hash(password, { type: argon2.argon2id });
    await pool.query('update public.akun_pengguna set password_hash=$2,must_change_password=false,updated_at=now() where id=$1 and role=\'guru\'', [req.session.userId, hash]);
    await pool.query('delete from public.sesi_pengguna where user_id=$1 and token_hash<>$2', [req.session.userId, crypto.createHash('sha256').update(req.session.token).digest('hex')]);
    req.session.mustChangePassword = false;
    res.json({ changed: true });
  } catch (error) { res.status(502).json({ error: 'Password belum dapat diubah.', detail: error.message }); }
});

app.get('/api/mobile/auth/me', sameOrigin, requireSession, requireTeacher, async (req, res) => {
  try {
    const { rows } = await pool.query(`select a.id,a.email,a.display_name as name,a.teacher_id,a.must_change_password,g.name as teacher_name,g.status,g.archived
      from public.akun_pengguna a join public.guru g on g.id=a.teacher_id where a.id=$1`, [req.session.userId]);
    if (!rows[0]) return res.status(404).json({ error: 'Profil guru tidak ditemukan.' });
    res.set('Cache-Control', 'no-store').json({ user: { ...rows[0], role: 'guru' } });
  } catch (error) { res.status(502).json({ error: 'Profil guru tidak dapat dimuat.', detail: error.message }); }
});

app.get('/api/mobile/teacher/attendance', sameOrigin, requireSession, requireTeacher, async (req, res) => {
  const month = typeof req.query.month === 'string' ? req.query.month : undefined;
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Bulan tidak valid.' });
  try {
    const { rows } = await pool.query('select public.export_relational_school_data() as payload');
    const payload = rows[0]?.payload;
    if (!payload) return res.status(503).json({ error: 'Data sekolah belum tersedia.' });
    const { rows: clockRows } = await pool.query("select to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD') as school_date, clock_timestamp() as server_now");
    res.set('Cache-Control', 'no-store').json(getTeacherAttendance(payload, req.session.teacherId, month, clockRows[0]));
  } catch (error) { res.status(502).json({ error: 'Riwayat absensi tidak dapat dimuat.', detail: error.message }); }
});

app.get('/api/mobile/teacher/payroll', sameOrigin, requireSession, requireTeacher, async (req, res) => {
  const month = typeof req.query.month === 'string' ? req.query.month : undefined;
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Bulan tidak valid.' });
  try {
    const { rows } = await pool.query('select public.export_relational_school_data() as payload');
    const payload = rows[0]?.payload;
    if (!payload) return res.status(503).json({ error: 'Data sekolah belum tersedia.' });
    const { rows: clockRows } = await pool.query("select to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD') as school_date, clock_timestamp() as server_now");
    res.set('Cache-Control', 'no-store').json(getTeacherPayroll(payload, req.session.teacherId, month, clockRows[0]));
  } catch (error) { res.status(502).json({ error: 'Informasi gaji tidak dapat dimuat.', detail: error.message }); }
});

app.get('/api/mobile/teacher/slip', sameOrigin, requireSession, requireTeacher, async (req, res) => {
  const month = typeof req.query.month === 'string' ? req.query.month : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Bulan tidak valid.' });
  try {
    const { rows } = await pool.query('select public.export_relational_school_data() as payload');
    const payload = rows[0]?.payload;
    const key = `${month}-${req.session.teacherId}`;
    const snapshot = payload?.final?.[key];
    if (!snapshot) return res.status(404).json({ error: 'Slip resmi tersedia setelah gaji difinalkan.' });
    const paid = payload.paid?.[key] || null;
    res.set('Cache-Control', 'no-store').json({ slip: snapshot, status: paid ? 'Dibayar' : 'Final', paymentDate: paid ? (typeof paid === 'string' ? paid : paid.date || null) : null });
  } catch (error) { res.status(502).json({ error: 'Slip gaji tidak dapat dimuat.', detail: error.message }); }
});

app.get('/api/clock', sameOrigin, requireSession, async (_req, res) => {
  try {
    const { rows } = await pool.query("select clock_timestamp() as now, to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD') as date, to_char(clock_timestamp() at time zone 'Asia/Jakarta','HH24:MI:SS') as time, 'Asia/Jakarta'::text as timezone");
    res.set('Cache-Control', 'no-store').json(rows[0]);
  } catch (error) {
    res.status(502).json({ error: 'Tidak dapat membaca jam Supabase.', detail: error.message });
  }
});

app.post('/api/admin/data/migrate-relational', sameOrigin, requireSession, requireUserManager, async (_req, res) => {
  try {
    const { rows: source } = await pool.query("select payload,revision from public.cadangan_data_sekolah where id='tk-aba'");
    if (!source[0]) return res.status(404).json({ error: 'Snapshot sumber school_data tidak ditemukan.' });
    const { rows: state } = await pool.query(`select
      (select count(*)::int from public.guru) as teachers,
      (select count(*)::int from public.pengaturan_sekolah) as settings`);
    if (state[0].teachers || state[0].settings) return res.status(409).json({ error: 'Tabel relasional sudah memiliki data. Import dibatalkan.' });
    const { rows } = await pool.query('select public.import_school_data_to_relational() as result');
    relationalMode = true;
    return res.set('Cache-Control', 'no-store').json({ imported: true, sourceRevision: Number(source[0].revision), result: rows[0].result });
  } catch (error) {
    return res.status(502).json({ error: 'Import relasional gagal; snapshot sumber tetap dipertahankan.', detail: error.message });
  }
});

app.use('/api/users', sameOrigin, requireSession, requireUserManager);
app.get('/api/users', async (_req, res) => {
  try {
    const { rows } = await pool.query("select id, email, display_name as name, role, active, created_at, updated_at from public.akun_pengguna where role in ('admin','kepala_sekolah') order by lower(display_name)");
    res.set('Cache-Control', 'no-store').json({ users: rows });
  } catch (error) { res.status(502).json({ error: 'Gagal memuat daftar akun.', detail: error.message }); }
});
app.get('/api/teacher-accounts/status', sameOrigin, requireSession, requireUserManager, async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(await getTeacherAuthStatus(pool));
  } catch (error) { res.status(502).json({ error: 'Status akun guru tidak dapat dimuat.', detail: error.message }); }
});
app.post('/api/users', async (req, res) => {
  const { email, name, role, password } = req.body || {};
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 254 ||
      typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
      !['admin', 'kepala_sekolah'].includes(role) || typeof password !== 'string' || password.length < 10 || password.length > 1024) {
    return res.status(400).json({ error: 'Isi email, nama, peran, dan password minimal 10 karakter dengan benar.' });
  }
  try {
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const { rows } = await pool.query('insert into public.akun_pengguna (email, display_name, role, password_hash) values ($1, $2, $3, $4) returning id, email, display_name as name, role, active, created_at', [email.trim().toLowerCase(), name.trim(), role, passwordHash]);
    res.status(201).json({ user: rows[0] });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Email sudah digunakan.' });
    res.status(502).json({ error: 'Gagal membuat akun.', detail: error.message });
  }
});
app.patch('/api/users/:id', async (req, res) => {
  const { active, role, password, name } = req.body || {};
  if (req.params.id === req.session.userId && active === false) return res.status(400).json({ error: 'Akun yang sedang dipakai tidak bisa dinonaktifkan.' });
  if (active !== undefined && typeof active !== 'boolean' || role !== undefined && !['admin', 'kepala_sekolah'].includes(role) || name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 100) || password !== undefined && (typeof password !== 'string' || password.length < 10 || password.length > 1024)) {
    return res.status(400).json({ error: 'Perubahan akun tidak valid. Password minimal 10 karakter.' });
  }
  try {
    const { rows: countRows } = await pool.query('select count(*)::int as count from public.akun_pengguna where active');
    const target = await pool.query("select id, active from public.akun_pengguna where id=$1 and role in ('admin','kepala_sekolah')", [req.params.id]);
    if (!target.rows[0]) return res.status(404).json({ error: 'Akun tidak ditemukan.' });
    if (target.rows[0].active && active === false && countRows[0].count <= 1) return res.status(400).json({ error: 'Tidak bisa menonaktifkan akun aktif terakhir.' });
    const hash = password === undefined ? null : await argon2.hash(password, { type: argon2.argon2id });
    const { rows } = await pool.query(`update public.akun_pengguna set
      active=coalesce($2, active), role=coalesce($3, role),
      display_name=coalesce($4, display_name), password_hash=coalesce($5, password_hash), updated_at=now()
      where id=$1 returning id, email, display_name as name, role, active, updated_at`,
    [req.params.id, active ?? null, role ?? null, name?.trim() || null, hash]);
    if (active === false || password !== undefined || role !== undefined) {
      await pool.query('delete from public.sesi_pengguna where user_id=$1', [req.params.id]);
      for (const [token, session] of sessions) if (session.userId === req.params.id) sessions.delete(token);
    }
    res.json({ user: rows[0] });
  } catch (error) { res.status(502).json({ error: 'Gagal memperbarui akun.', detail: error.message }); }
});

app.post('/api/teacher-photos/:id', sameOrigin, requireSession, requireUserManager, async (req, res) => {
  try {
    const teacher = await pool.query('select id from public.guru where id=$1', [req.params.id]);
    if (!teacher.rows[0]) return res.status(404).json({ error: 'Guru tidak ditemukan.' });
    const photo = await uploadWithPhotoLease(pool, () => storeTeacherPhoto(req.params.id, req.body?.photo));
    res.set('Cache-Control', 'no-store').json({ photo });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/teacher-photos/:id/:file', sameOrigin, requireSession, async (req, res) => {
  try {
    const photo = await readTeacherPhoto(req.path);
    if (!photo) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=3600').type(photo.type).send(photo.bytes);
  } catch { res.status(502).json({ error: 'Foto tidak dapat dimuat dari Supabase Storage.' }); }
});

app.use('/api/data', sameOrigin, requireSession, requireUserManager);

app.post('/api/attendance/gps/validate', sameOrigin, requireSession, requireUserManager, async (req, res) => {
  if (!['TK', 'PAUD'].includes(req.body?.unit)) return res.status(400).json({ error: 'Unit tidak valid.' });
  try {
    const { rows } = await pool.query("select settings,clock_timestamp() as now from public.pengaturan_sekolah where school_id='tk-aba'");
    const state = rows[0];
    const result = evaluateGps(state?.settings?.gps?.[req.body.unit], req.body.location, new Date(state?.now || Date.now()));
    res.set('Cache-Control', 'no-store').json({ ...result, unit: req.body.unit, serverNow: state?.now });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

app.get('/api/data', async (_req, res) => {
  try {
    if (!pool) return res.status(503).json({ error: 'SUPABASE_DATABASE_URL belum dikonfigurasi.' });
    await refreshRepositoryMode();
    if (relationalMode) {
      const { rows: snapshot } = await pool.query("select revision,updated_at,clock_timestamp() as server_now,to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD') as school_date from public.cadangan_data_sekolah where id='tk-aba'");
      const { rows } = await pool.query('select public.export_relational_school_data() as payload');
      return res.set('Cache-Control', 'no-store').json({ payload: rows[0].payload, revision: Number(snapshot[0]?.revision || 1), updatedAt: snapshot[0]?.updated_at || null, serverNow: snapshot[0]?.server_now, schoolDate: snapshot[0]?.school_date, repository: 'relational' });
    }
    const { rows } = await pool.query("select payload,revision,updated_at,clock_timestamp() as server_now,to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD') as school_date from public.cadangan_data_sekolah where id=$1", ['tk-aba']);
    const data = rows[0];
    if (!data) return res.json({ payload: null, revision: null, updatedAt: null });
    res.set('Cache-Control', 'no-store').json({ payload: data.payload, revision: Number(data.revision), updatedAt: data.updated_at, serverNow: data.server_now, schoolDate: data.school_date });
  } catch (error) {
    res.status(502).json({ error: 'Tidak dapat membaca data dari Supabase.', detail: error.message });
  }
});

app.put('/api/data', async (req, res) => {
  let { payload, basePayload, expectedRevision } = req.body || {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return res.status(400).json({ error: 'Payload harus berupa object JSON.' });
  if (expectedRevision != null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) return res.status(400).json({ error: 'expectedRevision tidak valid.' });
  try { validateGpsSettings(payload.settings); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  try {
    if (!pool) return res.status(503).json({ error: 'SUPABASE_DATABASE_URL belum dikonfigurasi.' });
    payload = await externalizeTeacherPhotos(payload, (id, photo) => uploadWithPhotoLease(pool, () => storeTeacherPhoto(id, photo)));
    await refreshRepositoryMode();
    const client = await pool.connect();
    try {
      await client.query('begin');
      let rows;
      let saveMode = 'record-delta';
      if (relationalMode) {
        if (expectedRevision == null) {
          ({ rows } = await client.query('select * from public.save_relational_school_data($1::jsonb,$2::bigint,$3::text)', [JSON.stringify(payload), expectedRevision ?? null, req.session.email]));
          saveMode = 'atomic-compatibility';
        } else {
          try {
            ({ rows } = await client.query('select * from public.simpan_perubahan_relasi($1::jsonb,$2::jsonb,$3::bigint,$4::text)', [JSON.stringify(basePayload || {}), JSON.stringify(payload), expectedRevision, req.session.email]));
          } catch (error) {
            if (error.code !== '0A000') throw error;
            ({ rows } = await client.query('select * from public.save_relational_school_data($1::jsonb,$2::bigint,$3::text)', [JSON.stringify(payload), expectedRevision, req.session.email]));
            saveMode = 'atomic-compatibility';
          }
        }
      } else {
        ({ rows } = await client.query('select payload, updated_at, revision from public.save_school_data($1::jsonb, $2::bigint, $3::text)', [JSON.stringify(payload), expectedRevision ?? null, req.session.email]));
      }
      const saved = rows[0];
      const accountSync = relationalMode ? { queued: true } : null;
      await client.query('commit');
      void teacherAuthWorker?.wake();
      return res.set('Cache-Control', 'no-store').json({ payload: saved.payload, revision: Number(saved.revision), updatedAt: saved.updated_at, repository: relationalMode ? 'relational' : undefined, saveMode: relationalMode ? saveMode : undefined, delta: saved.delta || null, accountSync });
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally { client.release(); }
  } catch (error) {
    if (error.code === '40001') return res.status(409).json({ error: 'Data berubah di perangkat lain. Muat ulang sebelum menyimpan.', detail: error.message });
    res.status(502).json({ error: 'Tidak dapat menyimpan data ke Supabase.', detail: error.message });
  }
});

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
app.get('/assets/logo-tk.png', (_req, res) => res.sendFile(path.join(projectRoot, 'logo tk.png')));
app.get('/assets/gps-settings.js', (_req, res) => res.set('Cache-Control', 'no-cache').type('application/javascript').sendFile(path.join(projectRoot, 'server', 'gps-settings.js')));
app.get('/assets/leaflet.js', (_req, res) => res.type('application/javascript').sendFile(path.join(projectRoot, 'server', 'node_modules', 'leaflet', 'dist', 'leaflet.js')));
app.get('/assets/leaflet.css', (_req, res) => res.type('text/css').sendFile(path.join(projectRoot, 'server', 'node_modules', 'leaflet', 'dist', 'leaflet.css')));
app.get('/assets/exceljs.min.js', (_req, res) => res.type('application/javascript').sendFile(path.join(projectRoot, 'server', 'node_modules', 'exceljs', 'dist', 'exceljs.min.js')));
app.get('/assets/reports-excel.js', (_req, res) => res.set('Cache-Control', 'no-cache').type('application/javascript').sendFile(path.join(projectRoot, 'server', 'reports-excel.js')));
app.get('/server/app.config.js', (_req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').send(
    `window.TK_ABA_BACKEND=${JSON.stringify({ enabled: true, url: process.env.APP_ORIGIN || '', version: '20261215-direct-supabase' })};` +
    `window.TK_ABA_SUPABASE=${JSON.stringify({ url: process.env.SUPABASE_URL || '', key: process.env.SUPABASE_PUBLISHABLE_KEY || '', direct: process.env.SUPABASE_DIRECT_CLIENTS === 'true' })};`
  );
});
app.get('/supabase-client-config.js', (_req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').send(
    `window.TK_ABA_SUPABASE=${JSON.stringify({ url: process.env.SUPABASE_URL || '', key: process.env.SUPABASE_PUBLISHABLE_KEY || '', direct: process.env.SUPABASE_DIRECT_CLIENTS === 'true' })};`
  );
});
app.get('/assets/supabase.umd.js', (_req, res) => res.type('application/javascript').sendFile(path.join(projectRoot, 'tk-guru-mobile', 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js')));
app.get('/teacher-app-config.js', (_req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').send(
    `window.TK_ABA_SUPABASE=${JSON.stringify({ url: process.env.SUPABASE_URL || '', key: process.env.SUPABASE_PUBLISHABLE_KEY || '', direct: process.env.SUPABASE_DIRECT_CLIENTS === 'true' })};`
  );
});
app.use('/teacher-app', express.static(path.join(projectRoot, 'tk-guru-mobile', 'dist'), { index: false, fallthrough: true }));
app.get(['/teacher-app', '/teacher-app/'], (_req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(projectRoot, 'tk-guru-mobile', 'dist', 'index.html')));
app.get(['/', '/apptk-v5.5.1.html'], (_req, res) => res.set('Cache-Control', 'no-store, no-cache, must-revalidate').sendFile(path.join(projectRoot, 'apptk-v5.5.1.html')));

const server = app.listen(port, host, async () => {
  console.log(`TK ABA backend listening at http://${host}:${port} (database auth enabled)`);
  await initializeInitialAdmin();
  teacherAuthWorker = startTeacherAuthSync(pool);
  startTeacherPhotoCleanup(pool);
});
