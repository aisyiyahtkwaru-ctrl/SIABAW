import fs from 'node:fs/promises';
import pg from 'pg';

const file = '202612170001_teacher_photo_cleanup.sql';
const migration = await fs.readFile(new URL(`../supabase/migrations/${file}`, import.meta.url), 'utf8');
const client = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query(migration);
  console.log(JSON.stringify({ migration: file, applied: true }));
} finally { await client.end(); }
