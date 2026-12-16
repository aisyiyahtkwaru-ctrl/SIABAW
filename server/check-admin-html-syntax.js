import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const htmlPath = path.join(fileURLToPath(new URL('../', import.meta.url)), 'apptk-v5.5.1.html');
const html = await fs.readFile(htmlPath, 'utf8');
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
const failures = [];
for (let index = 0; index < scripts.length; index++) {
  try { new Function(scripts[index]); }
  catch (error) { failures.push({ inlineScript: index + 1, error: error.message }); }
}
if (failures.length) {
  console.error(JSON.stringify(failures));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ inlineScripts: scripts.length, syntax: 'ok' }));
}
