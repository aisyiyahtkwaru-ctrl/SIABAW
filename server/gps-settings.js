const gpsDefaults = () => ({ enabled: false, name: '', latitude: null, longitude: null, radiusMeters: 100, maxAccuracyMeters: 50, maxAgeSeconds: 60 });
paths.target = paths.search;
function gpsSettingsPage() {
  const c = { ...gpsDefaults(), ...db.settings.gps?.[unit] };
  const input = (name, label, value, min, max, step = '1') => `<label for="gps-${name}">${label}<input id="gps-${name}" name="${name}" type="number" min="${min}" max="${max}" step="${step}" value="${esc(value ?? '')}" ${['latitude','longitude'].includes(name) ? '' : 'required'}></label>`;
  return hero('Lokasi GPS ' + unit, '') + `<form id="gps-settings" onsubmit="saveGpsSettings(event)"><div class="gps-fields"><label for="gps-enabled" class="gps-toggle"><input type="checkbox" id="gps-enabled" name="enabled" ${c.enabled ? 'checked' : ''}> Aktifkan GPS absensi ${unit}</label><label for="gps-name">Nama lokasi<input id="gps-name" name="name" maxlength="120" value="${esc(c.name)}"></label>${input('latitude', 'Lintang', c.latitude, -90, 90, 'any')}${input('longitude', 'Bujur', c.longitude, -180, 180, 'any')}${input('radiusMeters', 'Radius absensi (meter)', c.radiusMeters, 10, 1000)}${input('maxAccuracyMeters', 'Batas akurasi GPS (meter)', c.maxAccuracyMeters, 5, 200)}${input('maxAgeSeconds', 'Usia maksimal lokasi (detik)', c.maxAgeSeconds, 10, 300)}</div><div class="actions gps-actions"><button type="button" onclick="captureGpsLocation(this,false)">${ic('target')} Ambil lokasi perangkat</button><button type="button" onclick="testGpsLocation(this)">${ic('check')} Uji lokasi tersimpan</button><button type="submit" class="primary">${ic('save')} Simpan lokasi GPS</button></div><p id="gps-result" role="status" aria-live="polite"></p></form>`;
}
const gpsStyle = document.createElement('style');
gpsStyle.textContent = '.gps-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;max-width:960px}.gps-fields label{display:grid;gap:6px;min-width:0}.gps-fields input:not([type=checkbox]){width:100%;min-width:0}.gps-fields .gps-toggle{display:flex;align-items:center;gap:10px;grid-column:1/-1}.gps-toggle input{width:20px;height:20px}.gps-actions{margin:20px 0 12px;flex-wrap:wrap}#gps-result{min-height:24px}#gps-result[data-error=true]{color:#a52e4c}@media(max-width:600px){.gps-fields{grid-template-columns:1fr}.gps-actions button{min-height:44px;white-space:normal}}';
document.head.append(gpsStyle);
function gpsResult(message, error = false) { const el = document.getElementById('gps-result'); if (el) { el.textContent = message; el.dataset.error = String(error); } }
function getGpsPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(Error('Perangkat tidak mendukung lokasi GPS.'));
    navigator.geolocation.getCurrentPosition(p => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy, capturedAt: new Date(p.timestamp).toISOString() }), e => reject(Error(e.code === 1 ? 'Izin lokasi ditolak. Izinkan lokasi pada perangkat.' : e.code === 3 ? 'Pengambilan lokasi melewati batas waktu.' : 'Lokasi perangkat tidak tersedia.')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}
async function captureGpsLocation(button) {
  button.disabled = true; const form = document.getElementById('gps-settings'); gpsResult('Mengambil lokasi perangkat...');
  try { const p = await getGpsPosition(); if (!form.isConnected) return; form.elements.latitude.value = p.latitude.toFixed(7); form.elements.longitude.value = p.longitude.toFixed(7); form.dataset.zyDirty = 'true'; gpsResult('Lokasi diperoleh. Akurasi ' + Math.round(p.accuracy) + ' meter.'); }
  catch (e) { gpsResult(e.message, true); } finally { button.disabled = false; }
}
async function testGpsLocation(button) {
  const form = document.getElementById('gps-settings'), selectedUnit = unit;
  if (form.dataset.zyDirty === 'true') return gpsResult('Simpan perubahan lokasi sebelum pengujian.', true);
  button.disabled = true; gpsResult('Memeriksa lokasi perangkat...');
  try {
    const location = await getGpsPosition();
    const result = await schoolRepository.request('/api/attendance/gps/validate', { method: 'POST', body: JSON.stringify({ unit: selectedUnit, location }) });
    if (!form.isConnected) return;
    gpsResult(result.message + (result.distanceMeters !== undefined ? ' Jarak ' + Math.round(result.distanceMeters) + ' meter / radius ' + result.radiusMeters + ' meter.' : ''), !result.allowed);
  } catch (e) { gpsResult(e.message, true); } finally { button.disabled = false; }
}
async function saveGpsSettings(event) {
  event.preventDefault(); const form = event.currentTarget; if (form.dataset.saving === 'true') return;
  const values = new FormData(form), selectedUnit = unit;
  const c = { enabled: values.has('enabled'), name: String(values.get('name') || '').trim() };
  for (const key of ['latitude', 'longitude']) c[key] = String(values.get(key)).trim() === '' ? null : Number(values.get(key));
  for (const key of ['radiusMeters', 'maxAccuracyMeters', 'maxAgeSeconds']) c[key] = Number(values.get(key));
  if (c.enabled && (!c.name || c.latitude === null || c.longitude === null)) return gpsResult('Isi nama dan koordinat lokasi sebelum mengaktifkan GPS.', true);
  if ((c.latitude === null) !== (c.longitude === null)) return gpsResult('Isi lintang dan bujur secara lengkap.', true);
  if (c.latitude !== null && (!Number.isFinite(c.latitude) || Math.abs(c.latitude) > 90 || !Number.isFinite(c.longitude) || Math.abs(c.longitude) > 180)) return gpsResult('Koordinat lokasi tidak valid.', true);
  for (const [key, min, max] of [['radiusMeters', 10, 1000], ['maxAccuracyMeters', 5, 200], ['maxAgeSeconds', 10, 300]]) {
    if (!Number.isInteger(c[key]) || c[key] < min || c[key] > max) return gpsResult('Periksa radius, akurasi, dan usia maksimal lokasi.', true);
  }
  if (!schoolRepository.backend || !schoolRepository.token) return gpsResult('Masuk ke backend untuk menyimpan pengaturan GPS.', true);
  form.dataset.saving = 'true'; form.querySelector('[type=submit]').disabled = true;
  try {
    db.settings.gps = { ...db.settings.gps, [selectedUnit]: c }; mutation = 'Ubah lokasi GPS ' + selectedUnit;
    if (!persist()) throw Error(schoolRepository.error || 'Pengaturan GPS gagal disimpan.');
    gpsResult('Menyimpan lokasi ke Supabase...');
    if (!await schoolRepository.lastSave) throw Error(schoolRepository.error || 'Pengaturan GPS belum tersinkron.');
    delete form.dataset.zyDirty; gpsResult('Lokasi GPS ' + selectedUnit + ' tersimpan di Supabase.');
  } catch (e) { gpsResult(e.message, true); }
  finally { form.dataset.saving = 'false'; form.querySelector('[type=submit]').disabled = false; }
}
if (tab === 'gps') render();
