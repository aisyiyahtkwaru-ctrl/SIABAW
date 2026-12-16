import crypto from 'node:crypto';
import argon2 from 'argon2';

const teacherIdPattern = /^\w[\w-]*$/;

export function normalizePhone(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  if (digits.startsWith('8')) digits = '62' + digits;
  return /^62[1-9]\d{8,12}$/.test(digits) ? digits : '';
}

export function normalizeBirth(value) {
  const birth = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth)) return '';
  const date = new Date(`${birth}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === birth ? birth : '';
}

function birthFingerprint(birth) {
  return crypto.createHash('sha256').update(birth).digest('hex');
}

function initialPassword(birth) {
  // YYYYMMDD is unambiguous and is only the first password.
  return birth.replaceAll('-', '');
}

function accountEmail(loginId) {
  return `guru.${loginId}@tk-aba.local`;
}

export function teacherAccountReadiness(people) {
  const active = new Map();
  const missing = [];
  for (const teacher of people || []) {
    if (!teacherIdPattern.test(String(teacher.id || ''))) continue;
    const phone = normalizePhone(teacher.kontak);
    const birth = normalizeBirth(teacher.birth);
    const isActive = teacher.status === 'Aktif' && !teacher.archived;
    if (isActive && (!phone || !birth)) missing.push({ id: teacher.id, name: teacher.nama, missing: [!phone && 'kontak', !birth && 'birth'].filter(Boolean) });
    if (isActive && phone) {
      const previous = active.get(phone);
      if (previous) throw Error(`Nomor WhatsApp guru ${previous.name} dan ${teacher.nama} sama. Periksa data guru.`);
      active.set(phone, teacher);
    }
  }
  return { missing, active };
}

export async function synchronizeTeacherAccounts(client, people, actor = 'system') {
  const { missing } = teacherAccountReadiness(people);
  const current = await client.query(`select id,teacher_id,login_id,birth_fingerprint,active,must_change_password,display_name from public.akun_pengguna where role='guru'`);
  const byTeacher = new Map(current.rows.filter(row => row.teacher_id).map(row => [row.teacher_id, row]));
  const present = new Set();
  const seen = new Set();
  const result = { created: 0, updated: 0, deactivated: 0, missing };

  for (const teacher of people || []) {
    const teacherId = String(teacher.id || '');
    if (!teacherIdPattern.test(teacherId)) continue;
    seen.add(teacherId);
    const phone = normalizePhone(teacher.kontak);
    const birth = normalizeBirth(teacher.birth);
    const active = teacher.status === 'Aktif' && !teacher.archived && Boolean(phone && birth);
    const existing = byTeacher.get(teacherId);
    if (!active) {
      if (existing && (existing.active || existing.login_id)) {
        await client.query(`update public.akun_pengguna set email='guru.disabled.'||id::text||'@tk-aba.local',active=false,login_id=null,updated_at=now(),last_teacher_sync_at=now() where id=$1`, [existing.id]);
        await client.query('delete from public.sesi_pengguna where user_id=$1', [existing.id]);
        result.deactivated++;
      }
      continue;
    }
    present.add(teacherId);
    const fingerprint = birthFingerprint(birth);
    const changedIdentity = !existing || !existing.active || existing.login_id !== phone || existing.birth_fingerprint !== fingerprint;
    const hash = changedIdentity ? await argon2.hash(initialPassword(birth), { type: argon2.argon2id }) : null;
    if (existing) {
      const needsUpdate = !existing.active || existing.login_id !== phone || existing.birth_fingerprint !== fingerprint || existing.display_name !== String(teacher.nama || '').trim() || (changedIdentity && !existing.must_change_password);
      if (!needsUpdate) continue;
      await client.query(`update public.akun_pengguna set email=$2,display_name=$3,login_id=$4,teacher_id=$5,active=true,
        password_hash=coalesce($6,password_hash),birth_fingerprint=$7,must_change_password=$8,updated_at=now(),last_teacher_sync_at=now()
        where id=$1`, [existing.id, accountEmail(phone), String(teacher.nama || '').trim(), phone, teacherId, hash, fingerprint, changedIdentity ? true : existing.must_change_password]);
      if (changedIdentity) await client.query('delete from public.sesi_pengguna where user_id=$1', [existing.id]);
      result.updated++;
    } else {
      await client.query(`insert into public.akun_pengguna(email,display_name,role,password_hash,teacher_id,login_id,birth_fingerprint,must_change_password,last_teacher_sync_at)
        values($1,$2,'guru',$3,$4,$5,$6,true,now())`, [accountEmail(phone), String(teacher.nama || '').trim(), hash, teacherId, phone, fingerprint]);
      result.created++;
    }
  }
  for (const row of current.rows) {
    if (row.teacher_id && !seen.has(row.teacher_id)) {
      await client.query('delete from public.sesi_pengguna where user_id=$1', [row.id]);
      await client.query('delete from public.akun_pengguna where id=$1', [row.id]);
      result.deactivated++;
    }
  }
  if (result.created || result.updated || result.deactivated) {
    await client.query(`insert into public.log_audit(occurred_at,actor,action,details) values(now(),$1,'Sinkronisasi akun guru',$2)`, [actor, JSON.stringify(result)]).catch(() => {});
  }
  return result;
}

export function initialTeacherLoginDescription() {
  return 'Login memakai nomor WhatsApp ternormalisasi dan tanggal lahir format YYYYMMDD.';
}
