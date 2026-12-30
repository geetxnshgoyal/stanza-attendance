// Runs the whole website on this computer, for trying it out: npm start. At Vercel api/index.js takes its place.
import http from 'node:http';
import { randomInt } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize, sep } from 'node:path';
import { openApp } from './app.js';
import { PIECES } from './build.js';

const root = fileURLToPath(new URL('.', import.meta.url)), port = Number(process.env.PORT || 4600), folder = join(root, process.env.DATA || 'data/db');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm' };
const safety = JSON.parse(readFileSync(join(root, 'vercel.json'))).headers[0].headers.filter((h) => h.key !== 'Strict-Transport-Security');
const url = process.env.DATABASE_URL || null, code = process.env.SETUP_CODE || String(randomInt(1e7, 1e8));
if (!url) mkdirSync(folder, { recursive: true, mode: 0o700 });
const app = await openApp({ url, folder, env: { ...process.env, SETUP_CODE: code } });

async function file(path) {
  const rel = normalize(path === '/' ? 'index.html' : path.slice(1)), [to, from] = Object.entries(PIECES).filter(([k]) => !k || rel === k || rel.startsWith(k + sep)).sort((a, b) => b[0].length - a[0].length)[0];
  const base = join(root, from), full = to ? base + rel.slice(to.length) : join(base, rel);
  if (full !== base && !full.startsWith(base + sep)) return null;
  return readFile(full).catch(() => null);
}
http.createServer(async (req, res) => {
  for (const { key, value } of safety) res.setHeader(key, value);
  try {
    // Only this computer's own names, so that another website cannot pose as this one.
    if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) { res.writeHead(403); return res.end('Open this at localhost.'); }
    const u = new URL(req.url, `http://${req.headers.host}`);
    if (u.pathname.startsWith('/api/')) {
      const { 'x-real-ip': _, ...headers } = req.headers, body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
      const r = await app.fetch(new Request(u, { method: req.method, headers, body, duplex: 'half' }));
      res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const path = decodeURIComponent(u.pathname), data = await file(path);
    res.writeHead(data ? 200 : 404, { 'Content-Type': data ? types[extname(path) || '.html'] ?? 'application/octet-stream' : 'text/plain', 'Cache-Control': 'no-cache' });
    res.end(data ?? 'Not found');
  } catch (e) { if (!(e instanceof URIError)) console.error(e); if (!res.headersSent) res.writeHead(400); res.end(); }
}).listen(port, '127.0.0.1', async () => {
  console.log(`Attendance is running at http://localhost:${port}`);
  if (await app.staff.needsSetup()) console.log(`Setup code: ${code}`);
});
