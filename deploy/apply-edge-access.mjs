import fs from 'node:fs/promises';
import pg from '../server/node_modules/pg/lib/index.js';
const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await db.connect();
try{await db.query(await fs.readFile(new URL('../supabase/migrations/202612170005_pages_edge_access.sql',import.meta.url),'utf8'));console.log('Edge Storage policies and scheduled-job extensions applied.');}
finally{await db.end();}
