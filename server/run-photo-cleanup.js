import pg from 'pg';
import { cleanupTeacherPhotos, discoverUnusedPhotos } from './teacher-photo-cleanup.js';
import { storageConfigured } from './teacher-photos.js';

if (!storageConfigured()) throw Error('Supabase Storage belum dikonfigurasi.');
const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2 });
try {
  const discovered = await discoverUnusedPhotos(pool);
  const result = await cleanupTeacherPhotos(pool);
  const { rows } = await pool.query('select count(*)::integer as pending from public.antrean_pembersihan_foto_guru');
  console.log(JSON.stringify({ discovered, ...result, pending: rows[0].pending }));
} finally { await pool.end(); }
