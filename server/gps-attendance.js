import geolib from 'geolib';

export function validateGpsSettings(settings) {
  const gps = settings?.gps;
  if (gps === undefined) return;
  if (!gps || typeof gps !== 'object' || Array.isArray(gps)) throw Error('Pengaturan GPS tidak valid.');
  for (const unit of ['TK', 'PAUD']) {
    const config = gps[unit];
    if (config === undefined) continue;
    if (!config || typeof config.enabled !== 'boolean') throw Error('Status GPS ' + unit + ' tidak valid.');
    if (typeof config.name !== 'string' || config.name.length > 120) throw Error('Nama lokasi GPS ' + unit + ' tidak valid.');
    for (const [key, min, max] of [['radiusMeters', 10, 1000], ['maxAccuracyMeters', 5, 200], ['maxAgeSeconds', 10, 300]]) {
      if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) throw Error('Nilai ' + key + ' GPS ' + unit + ' tidak valid.');
    }
    const hasCoordinates = config.latitude !== null || config.longitude !== null;
    if (config.enabled || hasCoordinates) {
      if (!Number.isFinite(config.latitude) || Math.abs(config.latitude) > 90 || !Number.isFinite(config.longitude) || Math.abs(config.longitude) > 180) throw Error('Koordinat GPS ' + unit + ' tidak valid.');
    }
    if (config.enabled && !config.name.trim()) throw Error('Nama lokasi GPS ' + unit + ' wajib diisi.');
  }
}

export function evaluateGps(config, location, serverNow = new Date()) {
  if (!config?.enabled) return { allowed: false, code: 'GPS_DISABLED', message: 'GPS absensi unit ini belum diaktifkan.' };
  validateGpsSettings({ gps: { TK: config } });
  if (!location || !Number.isFinite(location.latitude) || Math.abs(location.latitude) > 90 || !Number.isFinite(location.longitude) || Math.abs(location.longitude) > 180 || !Number.isFinite(location.accuracy) || location.accuracy <= 0) return { allowed: false, code: 'INVALID_LOCATION', message: 'Koordinat atau akurasi lokasi tidak valid.' };
  if (location.isMock === true) return { allowed: false, code: 'MOCK_LOCATION', message: 'Lokasi simulasi tidak diterima.' };
  const captured = typeof location.capturedAt === 'string' ? Date.parse(location.capturedAt) : NaN;
  const age = (serverNow.getTime() - captured) / 1000;
  if (!Number.isFinite(age) || age < -10 || age > config.maxAgeSeconds) return { allowed: false, code: 'STALE_LOCATION', message: 'Lokasi sudah kedaluwarsa. Ambil lokasi terbaru.' };
  if (location.accuracy > config.maxAccuracyMeters) return { allowed: false, code: 'LOW_ACCURACY', message: `Akurasi GPS belum cukup. Maksimal ${config.maxAccuracyMeters} meter.` };
  const distanceMeters = geolib.getDistance({ latitude: config.latitude, longitude: config.longitude }, location, 0.01);
  const allowed = distanceMeters <= config.radiusMeters;
  return { allowed, code: allowed ? 'INSIDE_RADIUS' : 'OUTSIDE_RADIUS', distanceMeters, radiusMeters: config.radiusMeters, accuracyMeters: location.accuracy, message: allowed ? 'Lokasi berada dalam radius absensi.' : 'Lokasi berada di luar radius absensi.' };
}
