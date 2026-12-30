// Puts this folder's page on Firebase Hosting. Run: GOOGLE_APPLICATION_CREDENTIALS=<key file> node signin/deploy.js
import { createHash, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const k = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)), part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000), here = (f) => new URL(f, import.meta.url);
const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/firebase', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 900 })}`;
async function ask(method, url, data, headers = {}) {
  const raw = data instanceof URLSearchParams || Buffer.isBuffer(data), r = await fetch(url, { method, headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: raw ? data : data && JSON.stringify(data) }), text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}
const { access_token } = await ask('POST', 'https://oauth2.googleapis.com/token', new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${body}.${createSign('RSA-SHA256').update(body).sign(k.private_key, 'base64url')}` }));
const auth = { Authorization: `Bearer ${access_token}` }, API = 'https://firebasehosting.googleapis.com/v1beta1', site = `sites/${k.project_id}`;
if (process.argv[2] === 'look') { console.log(JSON.stringify(await ask('GET', `${API}/${site}/releases`, null, auth)).slice(0, 600)); process.exit(); }
const files = { '/index.html': 'index.html', '/signin.js': 'signin.js', '/app.js': '../node_modules/firebase/firebase-app-compat.js', '/auth.js': '../node_modules/firebase/firebase-auth-compat.js' };
const packed = Object.fromEntries(Object.entries(files).map(([to, from]) => { const z = gzipSync(readFileSync(here(from))); return [to, { z, hash: createHash('sha256').update(z).digest('hex') }]; }));
const version = await ask('POST', `${API}/${site}/versions`, { config: { headers: [{ glob: '**', headers: { 'Cache-Control': 'no-cache', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } }] } }, auth);
const { uploadUrl, uploadRequiredHashes = [] } = await ask('POST', `${API}/${version.name}:populateFiles`, { files: Object.fromEntries(Object.entries(packed).map(([to, p]) => [to, p.hash])) }, auth);
for (const h of uploadRequiredHashes) await ask('POST', `${uploadUrl}/${h}`, Object.values(packed).find((p) => p.hash === h).z, { ...auth, 'Content-Type': 'application/octet-stream' });
await ask('PATCH', `${API}/${version.name}?update_mask=status`, { status: 'FINALIZED' }, auth);
await ask('POST', `${API}/${site}/releases?versionName=${version.name}`, undefined, auth);
console.log(`https://${k.project_id}.firebaseapp.com is up to date`);
