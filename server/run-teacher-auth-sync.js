import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { processTeacherAuthQueue, getTeacherAuthStatus } from './teacher-auth-sync.js';

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw Error('Konfigurasi sinkronisasi Auth belum lengkap.');
const pool=new pg.Pool({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false},max:2});
const admin=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(12000)})}});
try {
  if(process.argv.includes('--verify-worker')) {
    const queued=await pool.query(`update public.antrean_sinkronisasi_auth_guru q set state='pending',next_attempt_at=now(),updated_at=now()
      from public.akun_pengguna a where a.teacher_id=q.teacher_id and a.role='guru' and a.active
      and a.auth_synced_at is not null and q.state='synced' returning q.teacher_id`);
    if(!queued.rowCount)throw Error('Tidak ada akun siap untuk pemeriksaan worker.');
    let completed=false;
    for(let attempt=0;attempt<12;attempt++){
      const pending=await pool.query("select count(*)::integer as pending from public.antrean_sinkronisasi_auth_guru where teacher_id=any($1::text[]) and state<>'synced'",[queued.rows.map(r=>r.teacher_id)]);
      if(!pending.rows[0].pending){completed=true;break;}
      await new Promise(resolve=>setTimeout(resolve,2500));
    }
    if(!completed)throw Error('Worker belum menyelesaikan pemeriksaan antrean.');
    console.log(JSON.stringify({automaticWorkerVerified:true,accountsProcessed:queued.rowCount}));
  }
  const result=await processTeacherAuthQueue(pool,admin.auth.admin);
  const status=await getTeacherAuthStatus(pool);
  console.log(JSON.stringify({processed:result,status:{ready:status.ready,pending:status.pending,incomplete:status.incomplete,errors:status.errors}}));
  if(result.failed || status.errors)process.exitCode=1;
} finally {await pool.end();}
