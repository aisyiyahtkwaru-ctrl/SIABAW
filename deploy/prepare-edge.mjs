import fs from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const dest=new URL('supabase/functions/siabaw-api/shared/',root);
await fs.mkdir(dest,{recursive:true});
for(const file of ['teacher-auth-sync.js','teacher-photo-cleanup.js','teacher-photos.js','gps-attendance.js']){
  let source=await fs.readFile(new URL('server/'+file,root),'utf8');
  if(file==='teacher-auth-sync.js'){
    source=source.replace("import argon2 from 'argon2';","import { hashPassword } from '../password.ts';").replace("from '@supabase/supabase-js'","from 'npm:@supabase/supabase-js@2.120.0'");
    source=source.replace(/await argon2.hash\(identity.birth.replaceAll\('-',''\),\{type:argon2.argon2id\}\)/g,"await hashPassword(identity.birth.replaceAll('-',''))");
  }
  if(file==='teacher-photos.js')source="import { Buffer } from 'node:buffer';\n"+source;
  if(file==='gps-attendance.js')source=source.replace("from 'geolib'","from 'npm:geolib@3.3.4'");
  if(source.includes('process.env'))source="import process from 'node:process';\n"+source;
  await fs.writeFile(new URL(file,dest),source);
}
const accounts=await fs.readFile(new URL('server/teacher-accounts.js',root),'utf8');
const start=accounts.indexOf('export function normalizePhone');
const end=accounts.indexOf('function birthFingerprint');
await fs.writeFile(new URL('teacher-accounts.js',dest),accounts.slice(start,end));
console.log('Edge Function shared modules prepared from tested server sources.');
