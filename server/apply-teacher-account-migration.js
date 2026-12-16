import fs from 'node:fs/promises';
import pg from 'pg';
const migration = await fs.readFile(new URL('../supabase/migrations/202612140014_akun_guru.sql', import.meta.url), 'utf8');
const client = new pg.Client({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
try { await client.query(migration); console.log(JSON.stringify({ migration: '202612140014_akun_guru.sql', applied: true })); }
finally { await client.end(); }
