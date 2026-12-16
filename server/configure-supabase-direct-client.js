import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tokenPath = path.join(root, 'tokensupebase_tk.txt');
const serverEnvPath = path.join(root, 'server', '.env');
const mobileEnvPath = path.join(root, 'tk-guru-mobile', '.env.local');

const tokenText = await fs.readFile(tokenPath, 'utf8');
const candidates = [...tokenText.matchAll(/sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)].map((match) => match[0]);
let publishableKey = candidates.find((value) => value.startsWith('sb_publishable_')) || '';
if (!publishableKey) {
  publishableKey = candidates.find((value) => {
    try {
      const payload = JSON.parse(Buffer.from(value.split('.')[1], 'base64url').toString('utf8'));
      return payload.role === 'anon';
    } catch { return false; }
  }) || '';
}
if (!publishableKey) throw new Error('File token tidak berisi sb_publishable key atau legacy anon key. Tidak ada file konfigurasi yang diubah.');

const serverText = await fs.readFile(serverEnvPath, 'utf8');
const url = serverText.match(/^SUPABASE_URL=(.+)$/m)?.[1]?.trim();
if (!url) throw new Error('SUPABASE_URL tidak ditemukan pada server/.env.');

const replaceOrAppend = (text, name, value) => {
  const line = `${name}=${value}`;
  const expression = new RegExp(`^${name}=.*$`, 'm');
  return expression.test(text) ? text.replace(expression, line) : `${text.trimEnd()}\n${line}\n`;
};
let nextServer = replaceOrAppend(serverText, 'SUPABASE_PUBLISHABLE_KEY', publishableKey);
nextServer = replaceOrAppend(nextServer, 'SUPABASE_DIRECT_CLIENTS', 'true');
await fs.writeFile(serverEnvPath, nextServer, 'utf8');

const mobileConfig = `VITE_SUPABASE_URL=${url}\nVITE_SUPABASE_PUBLISHABLE_KEY=${publishableKey}\n`;
await fs.writeFile(mobileEnvPath, mobileConfig, 'utf8');
console.log('Supabase direct-client configuration applied. Key value was not displayed.');
