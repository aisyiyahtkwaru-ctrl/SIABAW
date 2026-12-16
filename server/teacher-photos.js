import crypto from 'node:crypto';

export const PHOTO_BUCKET = 'foto-guru';
const photoPath = /^\/api\/teacher-photos\/([\w-]+)\/([a-f0-9]{64})\.(jpeg|png|webp)$/;

export function storageConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function storageRequest(path, options = {}) {
  if (!storageConfigured()) throw Error('Supabase Storage belum dikonfigurasi.');
  const response = await fetch(`${process.env.SUPABASE_URL}/storage/v1/${path}`, {
    ...options,
    headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, ...options.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error(`Supabase Storage gagal (${response.status}).`);
  return response;
}

export async function ensurePhotoBucket() {
  const response = await storageRequest('bucket');
  const buckets = await response.json();
  const bucket = buckets.find(b => b.id === PHOTO_BUCKET);
  const config = { public: false, file_size_limit: 500000, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'] };
  if (bucket) await storageRequest(`bucket/${PHOTO_BUCKET}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config) });
  else await storageRequest('bucket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: PHOTO_BUCKET, name: PHOTO_BUCKET, ...config }) });
}

export async function storeTeacherPhoto(id, data) {
  if (!/^[\w-]+$/.test(id)) throw Error('ID guru tidak valid.');
  const match = typeof data === 'string' && data.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw Error('Format foto tidak valid.');
  const bytes = Buffer.from(match[2], 'base64');
  const valid = match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!valid || !bytes.length || bytes.length > 500000) throw Error('Foto tidak valid atau melebihi 500 KB setelah kompresi.');
  const object = `${id}/${crypto.createHash('sha256').update(bytes).digest('hex')}.${match[1]}`;
  await storageRequest(`object/${PHOTO_BUCKET}/${object}`, {
    method: 'POST', headers: { 'Content-Type': `image/${match[1]}`, 'x-upsert': 'true', 'Cache-Control': '3600' }, body: bytes,
  });
  return `/api/teacher-photos/${object}`;
}

export async function externalizeTeacherPhotos(payload, store = storeTeacherPhoto) {
  const next = structuredClone(payload);
  for (const teacher of next.people || []) {
    if (!teacher.photo) continue;
    if (teacher.photo.startsWith('data:')) teacher.photo = await store(teacher.id, teacher.photo);
    else if (!photoPath.test(teacher.photo) || teacher.photo.split('/')[3] !== teacher.id) throw Error('Lokasi foto guru tidak valid.');
  }
  return next;
}

export async function readTeacherPhoto(path) {
  const match = path.match(photoPath);
  if (!match) return null;
  const response = await storageRequest(`object/authenticated/${PHOTO_BUCKET}/${match[1]}/${match[2]}.${match[3]}`);
  return { bytes: Buffer.from(await response.arrayBuffer()), type: `image/${match[3]}` };
}

export async function deleteTeacherPhotoObject(object) {
  if (!/^[\w-]+\/[a-f0-9]{64}\.(jpeg|png|webp)$/.test(object)) throw Error('Lokasi foto guru tidak valid.');
  await storageRequest(`object/${PHOTO_BUCKET}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [object] }),
  });
}
