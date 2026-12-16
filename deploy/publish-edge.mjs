import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import pg from '../server/node_modules/pg/lib/index.js';
const root=new URL('../',import.meta.url);
const credentials=await fs.readFile(new URL('tokensupebase_tk.txt',root),'utf8');
const token=credentials.match(/sbp_[A-Za-z0-9]+/)?.[0];
if(!token)throw Error('Token pengelolaan Supabase lokal tidak tersedia.');
const ref=new URL(process.env.SUPABASE_URL).hostname.split('.')[0];
const headers={Authorization:`Bearer ${token}`};
const key=crypto.randomBytes(32).toString('hex');
const api=async(path,options={})=>{
  const response=await fetch(`https://api.supabase.com/v1/projects/${ref}/${path}`,{...options,headers:{...headers,...options.headers},signal:AbortSignal.timeout(120000)});
  if(!response.ok){console.error('Supabase management request:',response.status,(await response.text()).replaceAll(token,'[redacted]').slice(0,1500));throw Error('Penerapan Supabase gagal.');}
  return response;
};
await api('secrets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify([
  {name:'SIABAW_DATABASE_URL',value:process.env.SUPABASE_DATABASE_URL},
  {name:'SIABAW_MAINTENANCE_KEY',value:key},
])});
const base=new URL('supabase/functions/siabaw-api/',root);
const form=new FormData();
form.append('metadata',new Blob([JSON.stringify({name:'siabaw-api',entrypoint_path:'index.ts',verify_jwt:false})],{type:'application/json'}));
const files=['index.ts','password.ts',...(await fs.readdir(new URL('shared/',base))).map(n=>'shared/'+n)];
for(const file of files)form.append('file',new Blob([await fs.readFile(new URL(file,base))],{type:'application/typescript'}),file);
const deployed=await (await api('functions/deploy?slug=siabaw-api',{method:'POST',body:form})).json();
console.log(JSON.stringify({function:deployed.slug||'siabaw-api',status:deployed.status||'deployed'}));
// Keep the scheduling secret inside Supabase Vault, never in browser assets or Git.
const db=new pg.Client({connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false}});
await db.connect();
try{
  await db.query(await fs.readFile(new URL('supabase/migrations/202612170005_pages_edge_access.sql',root),'utf8'));
  await db.query('begin');
  const existing=(await db.query("select id from vault.secrets where name='siabaw_maintenance_key'")).rows[0];
  if(existing)await db.query("select vault.update_secret($1,$2,'siabaw_maintenance_key','SIABAW scheduled Edge Function authentication')",[existing.id,key]);
  else await db.query("select vault.create_secret($1,'siabaw_maintenance_key','SIABAW scheduled Edge Function authentication')",[key]);
  const schedule=`select net.http_post(url := '${process.env.SUPABASE_URL}/functions/v1/siabaw-api/maintenance',
    headers := jsonb_build_object('Content-Type','application/json','x-maintenance-key',(select decrypted_secret from vault.decrypted_secrets where name='siabaw_maintenance_key' limit 1)),
    body := '{}'::jsonb, timeout_milliseconds := 55000);`;
  const jobs=(await db.query("select jobid from cron.job where jobname='siabaw-maintenance' ")).rows;
  for(const job of jobs)await db.query('select cron.unschedule($1::bigint)',[job.jobid]);
  await db.query("select cron.schedule('siabaw-maintenance','* * * * *',$1)",[schedule]);
  await db.query('commit');
  // Exercise the deployed worker without exposing its secret.
  const response=await fetch(`${process.env.SUPABASE_URL}/functions/v1/siabaw-api/maintenance`,{method:'POST',headers:{'Content-Type':'application/json','x-maintenance-key':key},body:'{}',signal:AbortSignal.timeout(60000)});
  console.log('Maintenance verification:',response.status,await response.text());
  if(!response.ok)process.exitCode=1;
}finally{await db.end();}
