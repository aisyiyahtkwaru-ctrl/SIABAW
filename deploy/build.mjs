import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Only publishable client configuration is embedded in the teacher application.
const url = process.env.SUPABASE_URL;
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!url || !publishableKey) throw Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in the hosting environment.');
execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], {
  cwd: fileURLToPath(new URL('../tk-guru-mobile/', import.meta.url)),
  stdio: 'inherit',
  env: { ...process.env, VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey },
});
