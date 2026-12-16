const origin = 'http://127.0.0.1:3000';
const checks = [
  ['health', '/api/health'],
  ['adminHtml', '/apptk-v5.5.1.html'],
  ['supabaseSdk', '/assets/supabase.umd.js'],
  ['adminSupabaseConfig', '/supabase-client-config.js'],
  ['teacherHtml', '/teacher-app/'],
];
const result = {};
for (const [name, route] of checks) {
  try {
    const response = await fetch(origin + route);
    const body = name === 'health' ? await response.json() : await response.text();
    result[name] = { status: response.status, ok: response.ok };
    if (name === 'health') result[name].relationalReady = body.relationalReady;
    if (name === 'adminSupabaseConfig') {
      result[name].directMode = body.includes('direct":true');
      result[name].hasPublishableKey = body.includes('sb_publishable_');
      result[name].urlMatchesProject = body.includes('jpcjondluopaphaspert.supabase.co');
    }
    if (name === 'teacherHtml') result[name].hasAppShell = body.includes('id="app"');
    if (name === 'supabaseSdk') result[name].hasCreateClient = body.includes('createClient');
  } catch (error) {
    result[name] = { ok: false, error: error.message };
  }
}
console.log(JSON.stringify(result));
