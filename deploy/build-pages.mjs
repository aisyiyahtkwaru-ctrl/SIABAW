import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const root=fileURLToPath(new URL('../',import.meta.url));
const output=path.join(root,'pages-dist');
const url=process.env.SUPABASE_URL||process.env.VITE_SUPABASE_URL;
const key=process.env.SUPABASE_PUBLISHABLE_KEY||process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
if(!url||!key)throw Error('Set public Supabase URL and publishable key.');
if(key===process.env.SUPABASE_SERVICE_ROLE_KEY)throw Error('Server key cannot be embedded in Pages.');
await fs.mkdir(path.join(output,'assets'),{recursive:true});await fs.mkdir(path.join(output,'server'),{recursive:true});
let html=await fs.readFile(path.join(root,'apptk-v5.5.1.html'),'utf8');
html=html.replaceAll('src="/assets/','src="./assets/').replaceAll('href="/assets/','href="./assets/').replaceAll('src="/server/','src="./server/').replace('src="/supabase-client-config.js"','src="./supabase-client-config.js"');
html=html.replace('<title>Zymata V5.5.1 • Attendance Fix</title>','<title>SIABAW — Admin</title>');
html=html.replace('<script src="./assets/supabase.umd.js"></script>','<script src="./assets/supabase.umd.js"></script><script src="./assets/static-adapter.js"></script>');
await fs.writeFile(path.join(output,'index.html'),html);await fs.writeFile(path.join(output,'.nojekyll'),'');
const config={url,key,direct:true,edge:true};
await fs.writeFile(path.join(output,'supabase-client-config.js'),'window.TK_ABA_SUPABASE='+JSON.stringify(config)+';');
await fs.writeFile(path.join(output,'server','app.config.js'),'window.TK_ABA_BACKEND={enabled:true,url:window.location.origin};window.TK_ABA_SUPABASE='+JSON.stringify(config)+';');
const copies={
  'logo tk.png':'assets/logo-tk.png',
  'deploy/static-adapter.js':'assets/static-adapter.js',
  'server/gps-settings.js':'assets/gps-settings.js',
  'server/reports-excel.js':'assets/reports-excel.js',
  'server/node_modules/exceljs/dist/exceljs.min.js':'assets/exceljs.min.js',
  'server/node_modules/leaflet/dist/leaflet.js':'assets/leaflet.js',
  'server/node_modules/leaflet/dist/leaflet.css':'assets/leaflet.css',
  'tk-guru-mobile/node_modules/@supabase/supabase-js/dist/umd/supabase.js':'assets/supabase.umd.js',
};
for(const [from,to]of Object.entries(copies)){
  if(from==='server/reports-excel.js'){
    const source=await fs.readFile(path.join(root,from),'utf8');
    await fs.writeFile(path.join(output,to),source.replace("'/assets/exceljs.min.js'","new URL('./assets/exceljs.min.js',document.baseURI).href"));
  }else await fs.copyFile(path.join(root,from),path.join(output,to));
}
await fs.cp(path.join(root,'server/node_modules/leaflet/dist/images'),path.join(output,'assets/images'),{recursive:true});
execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{cwd:path.join(root,'tk-guru-mobile'),stdio:'inherit',env:{...process.env,VITE_SUPABASE_URL:url,VITE_SUPABASE_PUBLISHABLE_KEY:key}});
await fs.cp(path.join(root,'tk-guru-mobile/dist'),path.join(output,'teacher-app'),{recursive:true});
console.log('GitHub Pages static site prepared in pages-dist.');
