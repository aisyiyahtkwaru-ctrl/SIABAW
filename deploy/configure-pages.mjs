import { execFileSync } from 'node:child_process';
import pg from '../server/node_modules/pg/lib/index.js';
const gh=process.env.GH_PATH||'gh';
const repo='aisyiyahtkwaru-ctrl/SIABAW';
for(const [name,value]of Object.entries({SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY:process.env.SUPABASE_PUBLISHABLE_KEY})){
  if(!value)throw Error('Public Supabase configuration missing.');
  try{execFileSync(gh,['api','--method','PATCH',`repos/${repo}/actions/variables/${name}`,'--input','-'],{input:JSON.stringify({name,value}),stdio:['pipe','pipe','pipe']});}
  catch{execFileSync(gh,['api','--method','POST',`repos/${repo}/actions/variables`,'--input','-'],{input:JSON.stringify({name,value}),stdio:['pipe','pipe','pipe']});}
}
console.log('GitHub Actions variables configured: URL and publishable key only.');
const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await db.connect();
try{
  const result=await db.query(`select j.active,j.schedule,
    (select status from cron.job_run_details r where r.jobid=j.jobid order by start_time desc limit 1) as last_dispatch,
    (select status_code from net._http_response where content like '%"auth"%' order by created desc limit 1) as last_http
    from cron.job j where j.jobname='siabaw-maintenance'`);
  console.log('Supabase scheduled maintenance:',JSON.stringify(result.rows[0]));
}finally{await db.end();}
