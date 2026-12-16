import { createClient } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { jsPDF } from 'jspdf';
import { getTeacherAttendance, getTeacherPayroll } from './teacher-data.js';
import { createTeacherPhotoLoader } from './teacher-photo.js';

const app = document.querySelector('#app');
const schoolLogoUrl = new URL('./assets/logo-tk.png', document.baseURI).href;

function applySchoolLogos() {
  app.querySelectorAll('.login-screen > .eyebrow, .brand-small > b, .card-account-brand > b').forEach((label) => {
    label.textContent = 'SIABAW';
  });
  app.querySelectorAll('.brand-mark').forEach((mark) => {
    const logo = document.createElement('img');
    logo.src = schoolLogoUrl;
    logo.alt = mark.closest('.login-screen') ? 'Logo TK ABA' : '';
    logo.width = 84;
    logo.height = 84;
    mark.classList.add('school-logo');
    mark.replaceChildren(logo);
  });
}
const supabaseConfig = {
  url: import.meta.env.VITE_SUPABASE_URL || window.TK_ABA_SUPABASE?.url || '',
  key: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || window.TK_ABA_SUPABASE?.key || '',
};
const supabase = supabaseConfig.url && supabaseConfig.key
  ? createClient(supabaseConfig.url, supabaseConfig.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } })
  : null;
const teacherPhotoLoader = createTeacherPhotoLoader(supabase);
let resolvedTeacherPhoto = '';
let user = null;
let tab = 'home';
let attendance = null;
let payroll = null;
let currentPayload = null;
let month = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }).slice(0, 7);
let serverClockOffset = 0;
let selectedUnit = '';
let actionBusy = false;
let toastTimer = 0;
let renderedDataKey = '';
let appLoading = false;
const esc = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const rupiah = (value) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(value || 0));

function showToast(message, tone = 'success') {
  document.querySelector('#app-toast')?.remove();
  clearTimeout(toastTimer);
  app.insertAdjacentHTML('beforeend', `<div class="app-toast ${tone}" id="app-toast" role="status">${esc(message)}</div>`);
  toastTimer = setTimeout(() => document.querySelector('#app-toast')?.remove(), 3600);
}

function teacherAuthEmail(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  if (digits.startsWith('8')) digits = `62${digits}`;
  return `guru.${digits}@tk-aba.local`;
}

async function directTeacherProfile() {
  const { data, error } = await supabase.rpc('client_link_current_teacher');
  if (error) throw error;
  return data;
}

async function directTeacherPayload() {
  const { data, error } = await supabase.rpc('client_teacher_data');
  if (error) throw error;
  return data;
}

function freshLocation() {
  return (async () => {
    try {
      const permissions = await Geolocation.checkPermissions();
      if (permissions.location !== 'granted' && permissions.coarseLocation !== 'granted') {
        const requested = await Geolocation.requestPermissions();
        if (requested.location !== 'granted' && requested.coarseLocation !== 'granted') throw new Error('Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi.');
      }
      const position = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
      return {
        latitude: position.coords.latitude, longitude: position.coords.longitude,
        accuracy: position.coords.accuracy, capturedAt: new Date(position.timestamp).toISOString(), isMock: position.coords.mocked === true,
      };
    } catch (error) {
      if (error.message?.includes('Izin lokasi')) throw error;
      if (navigator.geolocation) return await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
        (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy, capturedAt: new Date(position.timestamp).toISOString(), isMock: false }),
        (gpsError) => reject(new Error(gpsError.code === 1 ? 'Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi.' : gpsError.code === 2 ? 'Lokasi belum tersedia. Aktifkan GPS lalu coba lagi.' : 'Gagal mengambil lokasi. Coba lagi.')),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
      ));
      throw new Error('Lokasi belum tersedia. Aktifkan GPS lalu coba lagi.');
    }
  })();
}

async function recordAttendance(action) {
  if (actionBusy) return;
  actionBusy = true;
  render();
  let successMessage = '';
  try {
    const location = await freshLocation();
    const todayRecord = attendance.records.find((item) => item.date === attendance.schoolDate);
    const unit = selectedUnit || todayRecord?.unit || attendance?.teacher?.units?.[0];
    if (!unit) throw new Error('Unit penugasan tidak tersedia. Hubungi sekolah untuk memeriksa data guru.');
    const { data, error } = await supabase.rpc('client_teacher_attendance_action', { p_action: action, p_unit: unit, p_location: location });
    if (error) throw error;
    await loadApp();
    successMessage = `${action === 'check-in' ? 'Check-in' : 'Check-out'} tercatat pukul ${data.serverTime}.`;
  } catch (error) {
    actionBusy = false;
    render();
    showToast(error.message || 'Absensi gagal dicatat.', 'error');
    return;
  }
  actionBusy = false;
  render();
  if (successMessage) showToast(successMessage);
}

async function submitLeave(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  const earlyLeave = form.get('kind') === 'Pulang awal';
  submit.disabled = true;
  submit.textContent = 'Mengirim permohonan…';
  try {
    const result = earlyLeave
      ? await supabase.rpc('client_teacher_early_leave_request', {
        p_unit: form.get('unit'), p_date: form.get('startDate'), p_time: form.get('requestedTime'), p_note: form.get('note'),
      })
      : await supabase.rpc('client_teacher_leave_request', {
        p_kind: form.get('kind'), p_unit: form.get('unit'),
        p_start_date: form.get('startDate'), p_end_date: form.get('endDate'), p_note: form.get('note'),
      });
    const { error } = result;
    if (error) throw error;
    await loadApp();
    tab = 'leave';
    render();
    showToast(earlyLeave ? 'Pengajuan pulang awal dikirim · menunggu persetujuan sekolah.' : 'Permohonan dikirim · menunggu keputusan sekolah.');
  } catch (error) {
    submit.disabled = false;
    const message = document.querySelector('#leave-error');
    if (message) { message.textContent = error.message; message.hidden = false; }
    showToast(error.message || 'Permohonan belum berhasil dikirim.', 'error');
  }
}

function loginView(error = '') {
  teacherPhotoLoader.clear();
  resolvedTeacherPhoto = '';
  const icon = (content) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
  const eye = icon('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>');
  const eyeOff = icon('<path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.8 5.2A12 12 0 0 1 12 5c6.5 0 10 7 10 7a19 19 0 0 1-3.1 3.8M6.5 6.5A20 20 0 0 0 2 12s3.5 7 10 7a12 12 0 0 0 5.5-1.5"/>');
  app.innerHTML = `<section class="login-screen teacher-login" aria-labelledby="teacher-login-title">
    <div class="brand-mark">A</div><p class="eyebrow">SIABAW</p><p class="teacher-login-subtitle">RUANG GURU TK ABA</p>
    <div class="teacher-login-heading"><h1 id="teacher-login-title">Selamat datang kembali</h1><p class="muted">Kehadiran dan informasi Anda,<br>lebih dekat dalam satu genggaman.</p></div>
    <form id="login-form">
      <p class="teacher-login-alert" id="teacher-login-error" role="alert" ${error ? '' : 'hidden'}>${esc(error)}</p>
      <label class="teacher-login-field" for="teacher-phone">Nomor WhatsApp</label>
      <div class="teacher-login-input">${icon('<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 5h4m-3 14h2"/>')}<input id="teacher-phone" name="phone" type="tel" inputmode="tel" autocomplete="username" placeholder="08xxxxxxxxxx" aria-describedby="teacher-phone-help" required /></div>
      <p class="teacher-input-help" id="teacher-phone-help">Nomor yang terdaftar di sekolah.</p>
      <label class="teacher-login-field" for="teacher-password">Password</label>
      <div class="teacher-login-input">${icon('<rect x="4" y="10" width="16" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>')}<input id="teacher-password" name="password" type="password" autocomplete="current-password" placeholder="Masukkan password" required /><button class="teacher-password-toggle" id="teacher-password-toggle" type="button" aria-label="Tampilkan password" aria-controls="teacher-password" aria-pressed="false">${eye}</button></div>
      <div class="teacher-login-options"><button type="button" class="teacher-login-help-button" id="teacher-login-help" aria-expanded="false" aria-controls="teacher-login-help-text">Butuh bantuan masuk?</button></div>
      <p class="teacher-login-help-text" id="teacher-login-help-text" hidden>Gunakan nomor WhatsApp dan password dari sekolah. Jika belum diubah, password mengikuti tanggal lahir dalam format YYYYMMDD. Hubungi admin sekolah jika data atau akun Anda perlu diperiksa.</p>
      <button class="button primary full teacher-login-submit" type="submit"><span class="teacher-login-spinner" aria-hidden="true"></span><span class="teacher-submit-label">Masuk ke SIABAW</span>${icon('<path d="M5 12h14m-5-5 5 5-5 5"/>')}</button>
      <p id="teacher-login-status" class="teacher-login-status" role="status" aria-live="polite"></p>
    </form>
    <p class="teacher-login-footer">${icon('<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m9 12 2 2 4-4"/>')}Akun pribadi guru · TK ABA</p>
  </section>`;
  const formElement = document.querySelector('#login-form');
  const passwordInput = formElement.elements.password;
  const toggle = document.querySelector('#teacher-password-toggle');
  const alert = document.querySelector('#teacher-login-error');
  const status = document.querySelector('#teacher-login-status');
  let busy = false;
  toggle.addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(show));
    toggle.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Tampilkan password');
    toggle.innerHTML = show ? eyeOff : eye;
  });
  document.querySelector('#teacher-login-help').addEventListener('click', (event) => {
    const help = document.querySelector('#teacher-login-help-text');
    help.hidden = !help.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!help.hidden));
  });
  formElement.addEventListener('input', () => {
    alert.hidden = true;
    formElement.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
  });
  formElement.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const phone = String(form.get('phone') || '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '62').replace(/^8/, '628');
    if (!/^62[1-9]\d{8,12}$/.test(phone)) {
      alert.textContent = 'Periksa nomor WhatsApp Anda. Gunakan format 08… atau +62….';
      alert.hidden = false;
      formElement.elements.phone.setAttribute('aria-invalid', 'true');
      formElement.elements.phone.focus();
      return;
    }
    busy = true;
    formElement.setAttribute('aria-busy', 'true');
    formElement.querySelector('button[type="submit"]').disabled = true;
    formElement.querySelector('.teacher-submit-label').textContent = 'Sedang masuk…';
    status.textContent = 'Memeriksa akun Anda…';
    alert.hidden = true;
    try {
      if (!supabase) throw new Error('Konfigurasi Supabase belum tersedia pada aplikasi.');
      const { error } = await supabase.auth.signInWithPassword({ email: teacherAuthEmail(phone), password: form.get('password') });
      if (error) throw error;
      user = await directTeacherProfile();
      await loadApp();
    } catch (error) {
      await supabase?.auth.signOut({ scope: 'local' });
      // Auth callbacks may redraw the form; keep the entered values available.
      if (!formElement.isConnected) loginView();
      const currentForm = document.querySelector('#login-form');
      if (!currentForm) return;
      currentForm.elements.phone.value = String(form.get('phone') || '');
      currentForm.elements.password.value = String(form.get('password') || '');
      const message = /invalid login credentials|invalid credentials/i.test(error.message || '') ? 'Nomor WhatsApp atau password belum sesuai. Silakan periksa kembali.' : /fetch|network|timeout/i.test(error.message || '') ? 'Koneksi belum tersedia. Periksa internet lalu coba lagi.' : error.message || 'Belum berhasil masuk. Silakan coba kembali.';
      const currentAlert = document.querySelector('#teacher-login-error');
      currentAlert.textContent = message;
      currentAlert.hidden = false;
      currentForm.elements.password.focus();
    } finally {
      busy = false;
      if (formElement.isConnected) {
        formElement.removeAttribute('aria-busy');
        formElement.querySelector('button[type="submit"]').disabled = false;
        formElement.querySelector('.teacher-submit-label').textContent = 'Masuk ke SIABAW';
        status.textContent = '';
      }
    }
  });
  applySchoolLogos();
}

async function loadApp({ silent = false } = {}) {
  if (appLoading) return;
  appLoading = true;
  try {
    if (!supabase) throw new Error('Konfigurasi Supabase belum tersedia pada aplikasi.');
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData.session) { user = null; return loginView(); }
    user = await directTeacherProfile();
    const [payloadResult, clock, profilePhoto] = await Promise.all([
      directTeacherPayload(), supabase.rpc('client_school_clock'), teacherPhotoLoader.load(user.teacherId),
    ]);
    resolvedTeacherPhoto = profilePhoto;
    if (clock.error) throw clock.error;
    const payload = payloadResult;
    currentPayload = payload;
    const serverNow = clock.data?.serverNow || new Date().toISOString();
    const schoolDate = clock.data?.schoolDate || new Date().toISOString().slice(0, 10);
    const nextDataKey = JSON.stringify({ user, payload, schoolDate, month, profilePhoto });
    serverClockOffset = Date.parse(serverNow) - Date.now();
    if (silent && nextDataKey === renderedDataKey) return;
    attendance = getTeacherAttendance(payload, user.teacherId, month, { server_now: serverNow, school_date: schoolDate });
    const todayAttendance = attendance.records.find((record) => record.date === schoolDate);
    if (todayAttendance) selectedUnit = todayAttendance.unit;
    if (!selectedUnit || !payload.people?.[0]?.units?.includes(selectedUnit)) selectedUnit = payload.people?.[0]?.units?.[0] || '';
    payroll = getTeacherPayroll(payload, user.teacherId, month, { server_now: serverNow, school_date: schoolDate });
    renderedDataKey = nextDataKey;
    render();
  } catch (error) {
    if (silent) return;
    if (/sesi|masuk kembali/i.test(error.message)) { loginView(error.message); }
    else app.innerHTML = `<section class="error-page"><h1>Belum bisa memuat data</h1><p>${esc(error.message)}</p><button class="button primary" onclick="location.reload()">Coba lagi</button></section>`;
  } finally {
    appLoading = false;
  }
}

const moneyLine = (label, value, strong = false) => `<div class="money-line ${strong ? 'strong' : ''}"><span>${esc(label)}</span><b>${rupiah(value)}</b></div>`;
const initials = (value = '') => value.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toLocaleUpperCase('id-ID') || 'G';
const formatLongDate = (value) => new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${value || new Date().toISOString().slice(0,10)}T12:00:00+07:00`));
function homeView() {
  const today = attendance?.schoolDate;
  const todayRows = (attendance?.records || []).filter((row) => row.date === today);
  const todayAttendance = todayRows.length > 0;
  const row = todayRows.find((item) => item.unit === selectedUnit) || todayRows[0];
  const action = row?.checkIn ? (!row.checkOut ? 'check-out' : '') : 'check-in';
  const assignedUnits = attendance?.teacher?.units || [];
  const rows = (attendance?.records || []).slice(0, 4);
  const teacherName = user?.name || user?.teacher_name || 'Guru';
  const teacherPhoto = resolvedTeacherPhoto;
  const greeting = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) < 11 ? 'Selamat pagi' : Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) < 15 ? 'Selamat siang' : 'Selamat sore';
  return `<article class="attendance-card"><div class="card-account-bar"><div class="card-account-brand"><span class="brand-mark mini">A</span><b>Aisyiyah TK</b></div><button class="card-account-logout" id="card-logout" aria-label="Keluar akun">Keluar</button></div><div class="card-greeting"><div class="card-greeting-copy"><p class="card-kicker">${esc(formatLongDate(today))}</p><h1>${greeting},<br>${esc(teacherName)}</h1><p class="card-units">${esc(assignedUnits.join(' · ') || 'Guru TK ABA')}</p></div><div class="teacher-avatar" aria-label="Foto profil ${esc(teacherName)}"><span>${esc(initials(teacherName))}</span>${teacherPhoto ? `<img src="${esc(teacherPhoto)}" alt="Foto profil ${esc(teacherName)}" onerror="this.remove()" />` : ''}</div></div><div class="card-top"><span class="attendance-card-title">ABSENSI HARI INI</span><span class="attendance-live"><i></i> LANGSUNG</span></div><div class="attendance-mainline"><span class="attendance-state ${row?.checkOut ? 'complete' : row?.checkIn ? 'active' : 'waiting'}">${row?.checkOut ? 'Selesai' : row?.checkIn ? 'Sedang bertugas' : 'Belum absen'}</span></div><p class="attendance-summary">${esc(todayRows.map((x) => `${x.unit}: ${x.status}`).join(' · ') || 'Catat kehadiran Anda hari ini')}</p><div class="attendance-times"><div><small>MASUK</small><b>${esc(row?.checkIn || '—')}</b></div><span class="time-divider" aria-hidden="true"></span><div><small>PULANG</small><b>${esc(row?.checkOut || '—')}</b></div></div>${assignedUnits.length > 1 && !todayAttendance ? `<label class="unit-field">Pilih unit<select id="unit-select">${assignedUnits.map((unit) => `<option value="${esc(unit)}" ${unit === selectedUnit ? 'selected' : ''}>${esc(unit)}</option>`).join('')}</select></label>` : row ? `<p class="unit-summary">Lokasi tugas · ${esc(row.unit)}</p>` : ''}${action ? `<button class="button white-button full" id="attendance-action" ${actionBusy ? 'disabled' : ''}><span class="button-action-icon" aria-hidden="true">${action === 'check-in' ? '↗' : '↙'}</span>${actionBusy ? 'Mengambil lokasi…' : action === 'check-in' ? 'Check-in sekarang' : 'Check-out sekarang'}</button><p class="fine light-fine">Pastikan lokasi GPS aktif dan berada di area sekolah.</p>` : '<div class="attendance-done"><span>✓</span><div><b>Absensi hari ini lengkap</b><small>Terima kasih, semoga hari Anda menyenangkan.</small></div></div>'}</article>
    <div class="section-heading activity-heading"><div><p class="eyebrow">CATATAN HARIAN</p><h2>Absensi terbaru</h2></div><button class="text-button" data-tab="attendance">Lihat semua <span aria-hidden="true">→</span></button></div>
    <article class="list-card activity-card">${rows.length ? rows.map((item) => `<div class="history-row"><div class="date-chip"><b>${esc(item.date.slice(8, 10))}</b><small>${esc(new Intl.DateTimeFormat('id-ID',{month:'short',timeZone:'UTC'}).format(new Date(`${item.date}T12:00:00Z`)))}</small></div><div class="history-copy"><b>${esc(item.status)}</b><small>${esc(item.unit)} <span class="history-time">${esc(item.checkIn || '—')} – ${esc(item.checkOut || '—')}</span></small></div><span class="status-mark ${item.verified ? 'ok' : ''}">${item.verified ? '✓' : '·'}</span></div>`).join('') : '<div class="empty-state"><span aria-hidden="true">▤</span><p>Riwayat absensi akan tampil di sini.</p></div>'}</article>`;
}

function attendanceView() {
  const records = attendance?.records || [];
  return `<section class="page-heading"><p class="eyebrow">RIWAYAT</p><h1>Absensi</h1><p class="muted">Catatan absensi pribadi Anda.</p></section><label class="month-field">Pilih bulan<input type="month" id="month-select" value="${esc(month)}" /></label><article class="list-card">${records.length ? records.map((item) => `<div class="history-row"><div class="date-chip"><b>${esc(item.date.slice(8, 10))}</b><small>${esc(item.date.slice(5, 7))}</small></div><div class="history-copy"><b>${esc(item.status)}</b><small>${esc(item.unit)} · Masuk ${esc(item.checkIn || '—')} · Pulang ${esc(item.checkOut || '—')}</small></div><span class="tag ${item.verified ? 'verified' : ''}">${item.verified ? 'Terverifikasi' : 'Catatan'}</span></div>`).join('') : '<p class="empty">Belum ada catatan untuk bulan ini.</p>'}</article>`;
}

function leaveView() {
  const leaves = currentPayload?.leaves || [];
  const earlyLeaves = (currentPayload?.early55 || []).map((item) => ({ ...item, kind: 'Pulang awal', end: item.date }));
  const requests = [...leaves, ...earlyLeaves];
  const units = attendance?.teacher?.units || [];
  const today = attendance?.schoolDate || new Date().toISOString().slice(0, 10);
  return `<section class="page-heading"><p class="eyebrow">PERMOHONAN</p><h1>Izin & cuti</h1><p class="muted">Kirim izin, cuti, atau pengajuan pulang awal untuk disetujui sekolah.</p></section><form id="leave-form" class="leave-form"><label>Jenis permohonan<select name="kind" id="leave-kind"><option>Izin</option><option>Sakit</option><option>Cuti</option><option>Dinas Sekolah</option><option>Pulang awal</option></select></label><label>Unit<select name="unit">${units.length > 1 ? '<option value="ALL">Semua unit</option>' : ''}${units.map((unit) => `<option value="${esc(unit)}">${esc(unit)}</option>`).join('')}</select></label><div class="date-grid"><label>Tanggal<input name="startDate" type="date" min="${today}" value="${today}" required /></label><label class="leave-end-date">Selesai<input name="endDate" type="date" min="${today}" value="${today}" required /></label></div><label class="early-time-field" hidden>Jam rencana pulang<input name="requestedTime" type="time" min="00:01" max="23:59" value="12:00" /></label><label>Alasan<textarea name="note" rows="3" minlength="3" maxlength="500" placeholder="Jelaskan alasan permohonan" required></textarea></label><p class="fine early-leave-help" hidden>Pilih tanggal dan jam rencana pulang. Check-out awal dapat dilakukan setelah pengajuan disetujui sekolah.</p><p id="leave-error" class="error" hidden></p><button class="button primary full" type="submit">Kirim permohonan</button></form><div class="section-heading"><div><p class="eyebrow">RIWAYAT</p><h2>Permohonan saya</h2></div></div><article class="list-card">${requests.length ? requests.sort((a,b)=>(b.date||'').localeCompare(a.date||'')).map((leave) => `<div class="leave-row"><div><b>${esc(leave.kind)}</b><small>${esc(leave.date)}${leave.end && leave.end !== leave.date ? ` – ${esc(leave.end)}` : ''} · ${esc(leave.unit || 'Semua unit')}</small><small>${esc(leave.time ? `Jam pulang ${leave.time} · ` : '')}${esc(leave.note || '')}</small></div><span class="tag ${leave.status === 'Disetujui' ? 'verified' : ''}">${esc(leave.status)}</span></div>`).join('') : '<p class="empty">Belum ada permohonan izin.</p>'}</article>`;
}

function payrollView() {
  const p = payroll?.estimate;
  const available = payroll?.visible;
  return `<section class="page-heading"><p class="eyebrow">PENGHASILAN</p><h1>Gaji & slip</h1><p class="muted">Rincian gaji pribadi Anda.</p></section><label class="month-field">Periode gaji<input type="month" id="month-select" value="${esc(month)}" /></label>${!available ? '<article class="notice-card">Informasi gaji periode ini belum tersedia.</article>' : `<article class="salary-card"><div class="card-top"><span>GAJI BERSIH</span><span class="pill">${esc(payroll.label)}</span></div><p class="salary-total">${rupiah(p?.net)}</p>${moneyLine('Gaji pokok', p?.pokok)}${moneyLine('Tunjangan', p?.tunjangan)}${(p?.additions || []).map((item) => moneyLine(item.label || 'Tambahan', item.amount)).join('')}<hr/>${moneyLine('Total potongan', p?.cut ?? p?.totalDeductions)}<p class="fine">${esc(payroll.label === 'Estimasi sementara' ? 'Estimasi sementara · nominal bisa berubah.' : 'Nominal telah diverifikasi sekolah.')}</p></article>
      <div class="section-heading"><div><p class="eyebrow">RINCIAN</p><h2>Potongan absensi</h2></div></div><article class="list-card">${(p?.deductions55 || p?.deductions || []).map((item) => `<div class="deduction-row"><div><b>${esc(item.label)}</b></div><strong>${item.unknown || item.status === 'Belum ditentukan' || item.mode === 'Belum ditentukan' ? 'Belum ditentukan' : item.mode === 'Tanpa potongan' || item.status === 'Tanpa potongan' ? 'Tanpa potongan' : rupiah(item.amount)}</strong></div>`).join('') || '<p class="empty">Belum ada rincian potongan.</p>'}</article>
      ${(p?.deductions55 || p?.deductions || []).some((item) => item.status === 'Belum ditentukan') ? '<p class="notice-card">Sebagian aturan potongan masih menunggu penetapan sekolah.</p>' : ''}
      ${payroll.slipAvailable ? `<button class="button primary full" id="slip-button">Lihat / cetak slip gaji</button>` : '<p class="fine">Slip resmi tersedia setelah gaji difinalkan.</p>'}`}`;
}

function render() {
  if (!user) return loginView();
  const content = tab === 'attendance' ? attendanceView() : tab === 'leave' ? leaveView() : tab === 'pay' ? payrollView() : homeView();
  app.innerHTML = `<div class="app-shell"><header class="topbar ${tab === 'home' ? 'home-topbar' : ''}"><div class="brand-small"><span class="brand-mark mini">A</span><b>Aisyiyah TK</b></div><button class="icon-button" id="logout" aria-label="Keluar akun">Keluar</button></header><div class="content">${content}</div><nav class="bottom-nav" aria-label="Navigasi utama"><button data-tab="home" class="${tab === 'home' ? 'active' : ''}"><i>⌂</i><span>Beranda</span></button><button data-tab="attendance" class="${tab === 'attendance' ? 'active' : ''}"><i>▤</i><span>Absensi</span></button><button data-tab="leave" class="${tab === 'leave' ? 'active' : ''}"><i>＋</i><span>Izin</span></button><button data-tab="pay" class="${tab === 'pay' ? 'active' : ''}"><i>Rp</i><span>Gaji</span></button></nav></div>`;
  applySchoolLogos();
  document.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', () => navigateTab(button.dataset.tab)));
   const logout = async () => { await supabase?.auth.signOut(); user = null; loginView(); };
   document.querySelector('#logout')?.addEventListener('click', logout);
   document.querySelector('#card-logout')?.addEventListener('click', logout);
  document.querySelector('#month-select')?.addEventListener('change', async (event) => { month = event.target.value; await loadApp(); });
  document.querySelector('#slip-button')?.addEventListener('click', showSlip);
  document.querySelector('#attendance-action')?.addEventListener('click', () => {
    const row = attendance.records.find((item) => item.date === attendance.schoolDate && item.unit === selectedUnit);
    recordAttendance(row?.checkIn ? 'check-out' : 'check-in');
  });
  document.querySelector('#unit-select')?.addEventListener('change', (event) => { selectedUnit = event.target.value; render(); });
  document.querySelector('#leave-form')?.addEventListener('submit', submitLeave);
  document.querySelector('#leave-kind')?.addEventListener('change', (event) => {
    const early = event.target.value === 'Pulang awal';
    const endDate = document.querySelector('.leave-end-date');
    const timeField = document.querySelector('.early-time-field');
    const help = document.querySelector('.early-leave-help');
    const unitSelect = document.querySelector('#leave-form select[name="unit"]');
    const allUnits = unitSelect?.querySelector('option[value="ALL"]');
    const endInput = endDate?.querySelector('input');
    const timeInput = timeField?.querySelector('input');
    if (endDate) endDate.hidden = early;
    if (endInput) endInput.required = !early;
    if (timeField) timeField.hidden = !early;
    if (timeInput) timeInput.required = early;
    if (help) help.hidden = !early;
    if (allUnits) {
      allUnits.disabled = early;
      allUnits.hidden = early;
      if (early && unitSelect.value === 'ALL') unitSelect.value = unitSelect.options[1]?.value || '';
    }
  });
}

function navigateTab(nextTab) {
  if (nextTab === tab) return;
  const update = () => {
    tab = nextTab;
    render();
  };
  if (document.startViewTransition) {
    document.startViewTransition(update);
    return;
  }
  app.classList.add('page-transitioning');
  update();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => app.classList.remove('page-transitioning'));
  });
}

async function showSlip() {
  try {
    const p = payroll?.estimate;
    if (!payroll?.slipAvailable || !p) throw new Error('Slip resmi tersedia setelah gaji difinalkan.');
    const result = { status: payroll.label, paymentDate: payroll.paymentDate };
    const deductionRows = (p.deductions || p.deductions55 || []).map((item) => `<div class="money-line"><span>${esc(item.label)}</span><b>${item.unknown ? 'Belum ditentukan' : item.mode === 'Tanpa potongan' ? 'Tanpa potongan' : rupiah(item.amount)}</b></div>`).join('');
    const additionRows = (p.additions || []).map(item => moneyLine(item.label || 'Tambahan', item.amount)).join('');
    app.insertAdjacentHTML('beforeend', `<div class="modal-backdrop" id="slip-modal"><article class="slip-sheet"><button class="icon-button close-modal" id="close-slip">Tutup</button><p class="eyebrow">${esc(p.school || 'TK ABA')}</p><h1>Slip Gaji</h1><p>${esc(month)} · ${esc(result.status)}</p><hr/><h2>${esc(p.nama || user.name)}</h2><p>${esc((p.units || []).join(' · '))}</p>${moneyLine('Gaji pokok', p.pokok)}${moneyLine('Tunjangan', p.tunjangan)}${deductionRows}${moneyLine('Gaji bersih', p.net, true)}${result.paymentDate ? `<p class="fine">Tanggal dibayar: ${esc(result.paymentDate)}</p>` : ''}<button class="button primary full" id="download-slip">Unduh slip PDF</button></article></div>`);
    [...document.querySelectorAll('#slip-modal .money-line')].find(row => row.firstElementChild?.textContent === 'Tunjangan')?.insertAdjacentHTML('afterend', additionRows);
    document.querySelector('#close-slip').addEventListener('click', () => document.querySelector('#slip-modal').remove());
    document.querySelector('#download-slip').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = 'Menyiapkan PDF…';
      try {
        const pdf = new jsPDF();
        const left = 18;
        let y = 22;
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(11);
        pdf.setTextColor(35, 106, 67);
        pdf.text(String(p.school || 'TK ABA'), left, y);
        y += 12;
        pdf.setFontSize(20);
        pdf.setTextColor(25, 43, 34);
        pdf.text('Slip Gaji', left, y);
        y += 8;
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(10);
        pdf.setTextColor(90, 105, 95);
        pdf.text(`${month} · ${result.status}`, left, y);
        y += 12;
        pdf.setDrawColor(220, 230, 222);
        pdf.line(left, y, 192, y);
        y += 10;
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(13);
        pdf.setTextColor(25, 43, 34);
        pdf.text(String(p.nama || user.name || 'Guru'), left, y);
        y += 6;
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(10);
        pdf.setTextColor(90, 105, 95);
        pdf.text(String((p.units || []).join(' · ') || ' '), left, y);
        y += 12;
        const line = (label, value, strong = false) => {
          pdf.setFont('helvetica', strong ? 'bold' : 'normal');
          pdf.setFontSize(strong ? 12 : 10);
          pdf.setTextColor(strong ? 25 : 65, strong ? 82 : 82, strong ? 48 : 72);
          pdf.text(String(label), left, y);
          pdf.text(String(value), 192, y, { align: 'right' });
          y += strong ? 10 : 8;
        };
        line('Gaji pokok', rupiah(p.pokok));
        line('Tunjangan', rupiah(p.tunjangan));
        for (const item of p.additions || []) line(item.label || 'Tambahan', rupiah(item.amount));
        for (const item of p.deductions || p.deductions55 || []) line(item.label, item.unknown ? 'Belum ditentukan' : item.mode === 'Tanpa potongan' ? 'Tanpa potongan' : rupiah(item.amount));
        y += 2;
        pdf.setDrawColor(220, 230, 222);
        pdf.line(left, y, 192, y);
        y += 9;
        line('Gaji bersih', rupiah(p.net), true);
        if (result.paymentDate) {
          y += 3;
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(9);
          pdf.setTextColor(90, 105, 95);
          pdf.text(`Tanggal dibayar: ${result.paymentDate}`, left, y);
        }
        const safeName = String(p.nama || user.name || 'guru').normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '');
        const filename = `Slip-Gaji-${safeName}-${month}.pdf`;
        const blob = pdf.output('blob');
        if (Capacitor.isNativePlatform()) {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          const saved = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
          await Share.share({ title: 'Slip gaji', text: 'Slip gaji PDF', url: saved.uri, dialogTitle: 'Simpan atau bagikan slip gaji' });
        } else {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = filename;
          link.click();
          URL.revokeObjectURL(url);
        }
        button.textContent = 'PDF siap';
      } catch (error) {
        button.disabled = false;
        button.textContent = 'Unduh slip PDF';
        alert(error.message || 'PDF belum berhasil dibuat.');
      }
    });
  } catch (error) { alert(error.message); }
}

if (supabase) supabase.auth.onAuthStateChange((_event, session) => {
  if (!session) { user = null; loginView(); }
});
if (supabase) loadApp(); else loginView('Supabase URL dan publishable key belum dikonfigurasi.');
document.addEventListener('visibilitychange', () => { if (!document.hidden && supabase) loadApp({ silent: true }); });
setInterval(() => { if (!document.hidden && supabase) loadApp({ silent: true }); }, 60_000);
