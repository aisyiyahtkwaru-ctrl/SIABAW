import fs from 'node:fs/promises';
import pg from 'pg';
const migration='202612170003_teacher_payroll_inputs.sql';
const client=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await client.connect();
try {await client.query(await fs.readFile(new URL(`../supabase/migrations/${migration}`,import.meta.url),'utf8'));console.log(JSON.stringify({migration,applied:true}));}
finally {await client.end();}
