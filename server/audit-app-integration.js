import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { getTeacherAttendance, getTeacherPayroll } from '../tk-guru-mobile/teacher-data.js';
import { getTeacherAttendance as serverAttendance, getTeacherPayroll as serverPayroll } from './teacher-mobile-data.js';
import { teacherAccountReadiness } from './teacher-accounts.js';

const db = new pg.Client({ connectionString:process.env.SUPABASE_DATABASE_URL,ssl:{rejectUnauthorized:false} });
const report={checkedAt:new Date().toISOString(),checks:[],findings:[],coverage:{}};
const check=(label,ok)=>{report.checks.push({label,ok:Boolean(ok)});};
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
let payload,clock,teacherPayloads=[];
await db.connect();
try {
  const {rows}=await db.query("select public.export_relational_school_data() as payload, clock_timestamp() as server_now,to_char(clock_timestamp() at time zone 'Asia/Jakarta','YYYY-MM-DD') as school_date");
  ({payload,...clock}=rows[0]);
  check('snapshot_matches_relational_export',(await db.query("select payload=public.export_relational_school_data() as ok from public.cadangan_data_sekolah where id='tk-aba'")).rows[0]?.ok);
  const ready=teacherAccountReadiness(payload.people);
  report.coverage.teachers=payload.people.length;
  report.coverage.teachersMissingLoginData=ready.missing.map(t=>({teacherId:t.id,missing:t.missing}));
  report.coverage.gps=Object.fromEntries(['TK','PAUD'].map(u=>[u,Boolean(payload.settings?.gps?.[u]?.enabled)]));
  const accounts=(await db.query("select id,role,teacher_id,supabase_user_id from public.akun_pengguna where active order by role,id")).rows;
  report.coverage.activeAccounts=accounts.length;
  for(const account of accounts){
    check(`${account.role}:auth_link`,Boolean(account.supabase_user_id));
    if(!account.supabase_user_id)continue;
    await db.query('begin');
    try {
      await db.query("select set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claims',$2,true)",[account.supabase_user_id,JSON.stringify({sub:account.supabase_user_id,role:'authenticated'})]);
      await db.query('set local role authenticated');
      const role=(await db.query('select public.current_tk_aba_role() as role')).rows[0].role;
      check(`${account.role}:role_matches`,role===account.role);
      const time=(await db.query('select public.client_school_clock() as result')).rows[0].result;
      check(`${account.role}:school_clock`,Number.isFinite(Date.parse(time?.serverNow))&&time?.schoolDate===clock.school_date);
      if(account.role==='guru'){
        const data=(await db.query('select public.client_teacher_data() as result')).rows[0].result;
        const teacherId=account.teacher_id;
        check('teacher:only_own_profile',data.people.length===1&&data.people[0].id===teacherId);
        check('teacher:attendance_scope',Object.values(data.attendance5||{}).every(rows=>Object.keys(rows).every(k=>k.startsWith(teacherId+'|'))));
        for(const section of ['leaves','early55','piket52']) check(`teacher:${section}_scope`,(data[section]||[]).every(r=>r.id===teacherId));
        for(const section of ['final','paid','verified5','adjust5']) check(`teacher:${section}_scope`,Object.keys(data[section]||{}).every(k=>k.endsWith('-'+teacherId)));
        for(const section of ['attendance5','final','paid','verified5','adjust5']){
          const source=section==='attendance5'?Object.fromEntries(Object.entries(payload.attendance5||{}).map(([date,rows])=>[date,Object.fromEntries(Object.entries(rows).filter(([key])=>key.startsWith(teacherId+'|')))]).filter(([,rows])=>Object.keys(rows).length)):Object.fromEntries(Object.entries(payload[section]||{}).filter(([key])=>key.endsWith('-'+teacherId)));
          if(section!=='final')check(`teacher:${section}_matches_admin`,equal(source,data[section]||{}));
        }
        for(const section of ['leaves','early55','piket52'])check(`teacher:${section}_matches_admin`,equal((payload[section]||[]).filter(r=>r.id===teacherId),data[section]||[]));
        const profile=(await db.query('select public.client_teacher_profile() as result')).rows[0].result;
        check('teacher:profile_link',profile?.teacherId===teacherId);
        const sourceTeacher=payload.people.find(g=>g.id===teacherId);
        for(const field of ['shifts','assignmentBaseline','assignmentTimeline','salaryBaseline','salaryTimeline','mulai','archivedAt'])check(`teacher:payroll_input:${field}`,equal(sourceTeacher?.[field]??null,data.people[0][field]??null));
        check('teacher:holidays_input',equal(payload.holidays5||[],data.holidays5||[]));
        teacherPayloads.push({teacherId,data});
        await db.query('savepoint forbidden_admin');
        let denied=false;
        try {await db.query('select public.client_admin_school_data()');}catch(e){denied=e.code==='42501';await db.query('rollback to savepoint forbidden_admin');}
        check('teacher:admin_data_denied',denied);
      }else{
        const data=(await db.query('select public.client_admin_school_data() as result')).rows[0].result;
        check(`${account.role}:data_matches_export`,equal(data.payload,payload));
        await db.query('savepoint read_only_save');
        const noChange=await db.query('select * from public.client_save_school_data($1::jsonb,$1::jsonb,$2::bigint)',[JSON.stringify(data.payload),data.revision]);
        check(`${account.role}:unchanged_save_rpc`,equal(noChange.rows[0]?.payload,data.payload));
        await db.query('rollback to savepoint read_only_save');
      }
    }finally{await db.query('rollback');}
  }
  const protectedTables=['guru','absensi','penggajian','akun_pengguna','pengajuan_izin'];
  for(const table of protectedTables){
    const row=(await db.query('select has_table_privilege($1,$2,$3) as allowed',['authenticated','public.'+table,'SELECT'])).rows[0];
    check(`no_direct_table_read:${table}`,!row.allowed);
  }
  report.coverage.attendanceRecords=Object.values(payload.attendance5||{}).reduce((n,r)=>n+Object.keys(r).length,0);
  report.coverage.leaveRequests=payload.leaves?.length||0;
  report.coverage.earlyLeaveRequests=payload.early55?.length||0;
  report.coverage.finalPayroll=Object.keys(payload.final||{}).length;
  report.coverage.teacherSyncTriggers=(await db.query("select t.tgname as name from pg_trigger t where t.tgrelid='public.guru'::regclass and not t.tgisinternal order by t.tgname")).rows.map(r=>r.name);
}finally{await db.end();}

const {chromium}=await import('file:///C:/Users/PC/AppData/Local/npm-cache/_npx/420ff84f11983ee5/node_modules/playwright/index.mjs');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://localhost:3000');
  await page.locator('#admin-login-email').waitFor({state:'visible'});
  const months=[...new Set([clock.school_date.slice(0,7),...Object.keys(payload.attendance5||{}).map(d=>d.slice(0,7)),...Object.keys(payload.final||{}).map(k=>k.slice(0,7))])];
  for(const g of payload.people){
    for(const month of months){
      const mobileAtt=getTeacherAttendance(payload,g.id,month,clock);
      check('attendance:mobile_server_parity',equal(mobileAtt,serverAttendance(payload,g.id,month,clock)));
      const admin=await page.evaluate(({payload,id,period,now})=>{
        db=structuredClone(payload);schoolRepository.attendanceReady=false;schoolRepository.token='';
        supabaseClockOffset=Date.parse(now)-Date.now();month=period;
        return payData(db.people.find(g=>g.id===id));
      },{payload,id:g.id,period:month,now:clock.server_now});
      const mobile=getTeacherPayroll(payload,g.id,month,clock);
      const backend=serverPayroll(payload,g.id,month,clock);
      if(mobile.visible&&mobile.estimate?.net!==admin.net)report.findings.push({issue:'mobile_admin_payroll_mismatch',teacherId:g.id,month,adminNet:admin.net,mobileNet:mobile.estimate?.net});
      if(backend.visible&&backend.estimate?.net!==admin.net)report.findings.push({issue:'backend_admin_payroll_mismatch',teacherId:g.id,month,adminNet:admin.net,backendNet:backend.estimate?.net});
      const restricted=teacherPayloads.find(t=>t.teacherId===g.id);
      if(restricted){
        const ownPayroll=getTeacherPayroll(restricted.data,g.id,month,clock);
        if(ownPayroll.visible&&ownPayroll.estimate?.net!==admin.net)report.findings.push({issue:'teacher_rpc_payroll_mismatch',teacherId:g.id,month,adminNet:admin.net,teacherNet:ownPayroll.estimate?.net});
        check('teacher:attendance_visible_matches_admin',equal(getTeacherAttendance(restricted.data,g.id,month,clock),mobileAtt));
      }
    }
  }
  // Future policy fixtures expose differences hidden by current zero/default rates.
  const fixture=structuredClone(payload);const g=fixture.people[0];
  if(g){
    const date='2026-12-14';g.units=['TK'];g.assignmentBaseline=['TK'];g.assignmentTimeline=[];g.mulai='2020-01-01';g.archivedAt='';
    fixture.settings.TK={...fixture.settings.TK,start:'06:55',end:'11:30',days:[1,2,3,4,5,6]};
    fixture.holidays5=[];fixture.piket52=[];fixture.final={};fixture.verified5={};fixture.paid={};fixture.adjust5={};
    fixture.attendance5={[date]:{[g.id+'|TK']:{status:'Terlambat',masuk:'07:10',pulang:'11:30',verified:true,shiftSnapshot:{start:'07:00',end:'11:30',days:[1,2,3,4,5,6]}}}};
    fixture.policies55=[{month:'2026-12',rules:{late:{mode:'Per menit',rate:100}}}];
    const admin=await page.evaluate(({payload,id})=>{db=payload;month='2026-12';return payData(db.people.find(g=>g.id===id));},{payload:fixture,id:g.id});
    const mobile=getTeacherPayroll(fixture,g.id,'2026-12',clock),backend=serverPayroll(fixture,g.id,'2026-12',clock);
    if(admin.net!==mobile.estimate?.net)report.findings.push({issue:'fixture_mobile_shift_snapshot_mismatch',adminNet:admin.net,mobileNet:mobile.estimate?.net});
    if(admin.net!==backend.estimate?.net)report.findings.push({issue:'fixture_backend_per_minute_mismatch',adminNet:admin.net,backendNet:backend.estimate?.net});
    for(const scenario of ['holiday','unverified','unassigned','manual-components','no-checkout','early-leave']){
      const source=structuredClone(fixture),record=source.attendance5[date][g.id+'|TK'];
      if(scenario==='holiday')source.holidays5=[{date,unit:'TK'}];
      if(scenario==='unverified')record.verified=false;
      if(scenario==='unassigned'){source.people[0].assignmentBaseline=['PAUD'];source.people[0].assignmentTimeline=[];}
      if(scenario==='manual-components')source.adjust5={['2026-12-'+g.id]:[{kind:'Tambah',label:'Tambahan uji',amount:12000},{kind:'Potong',label:'Potongan uji',amount:3000}]};
      if(scenario==='no-checkout'){record.pulang='';record.missingConfirmed=true;source.policies55[0].rules.missing={mode:'Per kejadian',rate:1500};}
      if(scenario==='early-leave'){record.pulang='10:30';source.early55=[{id:g.id,unit:'TK',date,time:'10:00',status:'Disetujui'}];source.policies55[0].rules.early={mode:'Per menit',rate:100};}
      const adminResult=await page.evaluate(({payload,id})=>{db=payload;month='2026-12';return payData(db.people.find(g=>g.id===id));},{payload:source,id:g.id});
      const mobileResult=getTeacherPayroll(source,g.id,'2026-12',clock);
      check(`fixture:${scenario}_payroll_parity`,adminResult.net===mobileResult.estimate?.net);
    }
    const snapshot={id:g.id,nama:'Preview',units:['TK'],pokok:1000000,tunjangan:220000,extra:[{kind:'Tambah',label:'Tambahan uji',amount:20000},{kind:'Potong',label:'Potongan uji',amount:10000}],cut:10000,net:1210000,deductions55:[]};
    const finalPayload=structuredClone(fixture);finalPayload.final={['2026-12-'+g.id]:snapshot};
    const finalResult=getTeacherPayroll(finalPayload,g.id,'2026-12',clock);
    check('fixture:final_slip_itemized_total',finalResult.estimate.pokok+finalResult.estimate.tunjangan+finalResult.estimate.additions.reduce((n,i)=>n+i.amount,0)-finalResult.estimate.totalDeductions===snapshot.net);
    check('fixture:final_slip_manual_deduction',finalResult.estimate.deductions.some(i=>i.label==='Potongan uji'&&i.amount===10000));
  }
  check('admin:javascript_errors',errors.length===0);
  report.coverage.payrollMonths=months;
  const mobilePage=await browser.newPage({viewport:{width:375,height:812}});
  await mobilePage.route('**/app.js*',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text())+`
      window.previewAuditedSlip = () => {
        user={teacherId:'preview',name:'Guru Uji'};month='2026-12';
        const payload={people:[{id:'preview',nama:'Guru Uji',units:['TK']}],final:{'2026-12-preview':{
          nama:'Guru Uji',units:['TK'],pokok:1000000,tunjangan:220000,cut:10000,net:1210000,
          extra:[{kind:'Tambah',label:'Tambahan uji',amount:20000},{kind:'Potong',label:'Potongan uji',amount:10000}],deductions55:[]
        }}};
        payroll=getTeacherPayroll(payload,'preview',month,{school_date:'2026-12-17',server_now:new Date().toISOString()});
        showSlip();
      };
    `});
  });
  await mobilePage.goto('http://localhost:5173');
  await mobilePage.waitForFunction(()=>typeof window.previewAuditedSlip==='function');
  await mobilePage.locator('.login-screen').waitFor();
  await mobilePage.evaluate(()=>window.previewAuditedSlip());
  check('fixture:slip_additions_rendered',await mobilePage.locator('#slip-modal').getByText('Tambahan uji',{exact:true}).count()===1);
  check('fixture:slip_manual_cuts_rendered',await mobilePage.locator('#slip-modal').getByText('Potongan uji',{exact:true}).count()===1);
  const download=mobilePage.waitForEvent('download');
  await mobilePage.locator('#download-slip').click();
  check('fixture:slip_pdf_download',(await download).suggestedFilename().endsWith('.pdf'));
  await mobilePage.close();
}finally{await browser.close();}
report.failedChecks=report.checks.filter(c=>!c.ok);
await fs.writeFile(new URL('./integration-audit-results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({passed:report.checks.filter(c=>c.ok).length,failedChecks:report.failedChecks,findings:report.findings,coverage:report.coverage}));
if(report.failedChecks.length||report.findings.length)process.exitCode=1;
