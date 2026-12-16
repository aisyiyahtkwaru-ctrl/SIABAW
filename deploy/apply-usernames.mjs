import fs from 'node:fs/promises';
import pg from '../server/node_modules/pg/lib/index.js';
const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await db.connect();
try{
  await db.query(await fs.readFile(new URL('../supabase/migrations/202612170007_admin_usernames.sql',import.meta.url),'utf8'));
  const rows=(await db.query("select role,username,active,supabase_user_id is not null as linked from public.akun_pengguna where role in ('admin','kepala_sekolah') order by role")).rows;
  console.log(JSON.stringify({usernameMigrationApplied:true,accounts:rows}));
}finally{await db.end();}
