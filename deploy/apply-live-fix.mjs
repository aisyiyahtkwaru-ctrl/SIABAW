import fs from 'node:fs/promises';
import pg from '../server/node_modules/pg/lib/index.js';
const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});await db.connect();
try{await db.query(await fs.readFile(new URL('../supabase/migrations/202612170006_approved_leave_attendance.sql',import.meta.url),'utf8'));console.log('Approved leave date guard migration applied.');}finally{await db.end();}
