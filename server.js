import http from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, extname, normalize, sep } from 'node:path';
import './public/real.js';
import { openStore, UserError, dateOf } from './db.js';
import { openTablets } from './tablet.js';
import { openCable } from './cable.js';
import { openMail } from './mail.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 4600);
const store = openStore(process.env.DB_FILE ? join(root, process.env.DB_FILE) : join(root, 'data', 'attendance.db'));
const apk = join(root, 'tablet', 'stanza-tablet.apk');
const tablets = openTablets(store, Number(process.env.TABLET_PORT || 4601)), cable = openCable({ root, apk, tablets }), mail = openMail(store, tablets);

const faceApi = join(root, 'node_modules', '@vladmandic', 'face-api');
const pub = join(root, 'public');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.bin': 'application/octet-stream', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };

// Admin PIN and sessions. Sessions live in memory, so a restart signs the admin out.
const sessions = new Map();
const SESSION_MS = 8 * 3600e3;
let failures = 0, lockedUntil = 0;
const hash = (pin, salt) => scryptSync(pin, salt, 32);
const sessionOf = (req) => /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
const isAdmin = (req) => (sessions.get(sessionOf(req)) ?? 0) > Date.now();
function startSession(res) {
  const id = randomBytes(32).toString('hex');
  sessions.set(id, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', `sid=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
}
function checkPin(pin) {
  if (Date.now() < lockedUntil) throw new UserError('Too many wrong PINs. Wait one minute and try again.', 429);
  const [salt, want] = store.raw('admin_pin').split(':');
  if (!timingSafeEqual(hash(String(pin ?? ''), salt), Buffer.from(want, 'hex'))) {
    if (++failures >= 5) { failures = 0; lockedUntil = Date.now() + 60e3; }
    throw new UserError('Wrong PIN.', 401);
  }
  failures = 0;
}

// The page sends what its models read in each picture. The same rules decide here and on the page.
const level = () => store.settings().real_check;
function mustBeReal(readings) {
  const v = Real.decide(readings, level());
  if (v.state !== 'real') throw new UserError(Real.WHY[v.state === 'fake' ? v.reason : 'unsure'], 403);
  return v;
}
function scan(face) {
  const v = Real.decide(face.readings, level());
  if (v.state !== 'real') {
    const reason = v.state === 'fake' ? v.reason : 'unsure';
    store.block(store.match(face)?.id ?? null, reason, v.score, JSON.stringify(v.detail));
    return { result: 'refused', reason };
  }
  const r = store.scan(face, new Date(), v.score), jpeg = r.id && store.photo(r.id);
  return jpeg ? { ...r, photo: `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}` } : r;
}

const open = {
  'GET /api/state': (req) => {
    const s = store.settings();
    return { company: s.company, selfRegister: s.self_register, realCheck: s.real_check, needsSetup: !store.raw('admin_pin'), admin: isAdmin(req), old: store.hasOld(), enrolled: store.employees().filter((e) => e.faces).length };
  },
  'POST /api/setup': (req, res, { body }) => {
    if (store.raw('admin_pin')) throw new UserError('Setup is already done.', 409);
    if (!/^\d{4,12}$/.test(body.pin ?? '')) throw new UserError('Choose a PIN of 4 to 12 digits.');
    store.saveSettings({ company: body.company });
    const salt = randomBytes(16).toString('hex');
    store.setRaw('admin_pin', `${salt}:${hash(body.pin, salt).toString('hex')}`);
    startSession(res);
  },
  'POST /api/login': (req, res, { body }) => {
    if (!store.raw('admin_pin')) throw new UserError('Set up the app first.', 409);
    checkPin(body.pin);
    startSession(res);
  },
  'POST /api/logout': (req) => { sessions.delete(sessionOf(req)); },
  'POST /api/register/check': (req, res, { body }) => { store.canRegister(body, isAdmin(req)); },
  'POST /api/register': (req, res, { body }) => { mustBeReal(body.readings); return store.register(body, isAdmin(req)); },
  'GET /api/today': () => store.todayList(),
  'POST /api/scan': (req, res, { body }) => scan(body),
};
const admin = {
  'GET /api/employees': () => store.employees(),
  // The admin vouches for the photos, so uploads skip the real face check.
  'POST /api/employees': (req, res, { body }) => store.register(body, true),
  'PUT /api/employees/:id': (req, res, { id, body }) => store.updateEmployee(id, body),
  'DELETE /api/employees/:id': (req, res, { id }) => store.removeEmployee(id),
  'PUT /api/employees/:id/face': (req, res, { id, body }) => store.saveFace(id, body, true),
  'GET /api/day': (req, res, { query }) => store.day(query.get('date') ?? dateOf(new Date())),
  'GET /api/month': (req, res, { query }) => store.month(query.get('month') ?? ''),
  'PUT /api/attendance': (req, res, { body }) => store.correct(Number(body.employee_id), String(body.date), body.marked_at),
  'GET /api/blocked': () => store.blockedList(),
  'GET /api/settings': () => store.settings(),
  'PUT /api/settings': (req, res, { body }) => store.saveSettings(body),
  'GET /api/tablets': () => ({ ...tablets.state(), cable: cable.state() }),
  'POST /api/tablets': () => tablets.add(),
  'DELETE /api/tablets/:id': (req, res, { id }) => tablets.remove(id),
  'PUT /api/tablets/password': (req, res, { body }) => tablets.savePassword(body.password),
  'POST /api/tablets/cable': () => cable.start(),
  'GET /api/mail': () => mail.state(),
  'PUT /api/mail': (req, res, { body }) => mail.save(body),
  'POST /api/mail/test': () => mail.test(),
  'POST /api/mail/waiting': (req, res, { body }) => mail.decide(body),
};

async function readBody(req) {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw new UserError('Send JSON.', 415);
  let size = 0; const parts = [];
  for await (const c of req) { if ((size += c.length) > 200_000) throw new UserError('Request is too large.', 413); parts.push(c); }
  let body;
  try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { throw new UserError('Send valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError('Send a JSON object.');
  return body;
}

async function sendFile(res, base, rel) {
  const file = normalize(join(base, rel));
  if (!file.startsWith(base + sep)) throw new UserError('Not found.', 404);
  let data;
  try { data = await readFile(file); } catch { throw new UserError('Not found.', 404); }
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': base === pub ? 'no-cache' : 'max-age=86400' });
  res.end(data);
}

async function handle(req, res) {
  // Only answer to this computer's own names, so other websites cannot reach the API.
  const host = req.headers.host ?? '';
  if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) throw new UserError('Open this app at localhost.', 403);
  if (req.headers.origin && req.headers.origin !== `http://${host}`) throw new UserError('Request blocked.', 403);

  const url = new URL(req.url, `http://${host}`);
  const path = decodeURIComponent(url.pathname);
  if (path.startsWith('/api/')) {
    if (req.method === 'GET' && path === '/api/export.csv') {
      if (!isAdmin(req)) throw new UserError('Sign in first.', 401);
      const ym = url.searchParams.get('month') ?? '';
      const text = store.csv(ym);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="attendance-${ym}.csv"` });
      return res.end(text);
    }
    if (req.method === 'GET' && path === '/api/tablet.apk') {
      if (!isAdmin(req)) throw new UserError('Sign in first.', 401);
      const { size } = await stat(apk).catch(() => { throw new UserError('The app for the tablet is missing. It should be tablet/stanza-tablet.apk in the folder of this app.', 404); });
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': size, 'Content-Disposition': 'attachment; filename="stanza-tablet.apk"' });
      return createReadStream(apk).pipe(res);
    }
    const id = /^\/api\/employees\/(\d+)/.exec(path)?.[1], tablet = /^\/api\/tablets\/([0-9a-f]{16})$/.exec(path)?.[1];
    if (req.method === 'GET' && id && path === `/api/employees/${id}/photo`) {
      if (!isAdmin(req)) throw new UserError('Sign in first.', 401);
      const jpeg = store.photo(Number(id));
      if (!jpeg) throw new UserError('No photo.', 404);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      return res.end(jpeg);
    }
    const key = `${req.method} ${id ? path.replace(`/employees/${id}`, '/employees/:id') : tablet ? '/api/tablets/:id' : path}`;
    const fn = Object.hasOwn(open, key) ? open[key] : Object.hasOwn(admin, key) ? admin[key] : null;
    if (!fn) throw new UserError('Not found.', 404);
    if (Object.hasOwn(admin, key) && !isAdmin(req)) throw new UserError('Sign in first.', 401);
    const body = req.method === 'GET' ? {} : await readBody(req);
    const out = (await fn(req, res, { id: tablet ?? Number(id), body, query: url.searchParams })) ?? { ok: true };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(out));
  }
  if (req.method !== 'GET') throw new UserError('Not found.', 404);
  if (path === '/') return sendFile(res, pub, 'index.html');
  if (path === '/register') return sendFile(res, pub, 'register.html');
  if (path === '/admin') return sendFile(res, pub, 'admin.html');
  if (path === '/vendor/face-api.js') return sendFile(res, faceApi, 'dist/face-api.js');
  if (path.startsWith('/vendor/onnxruntime/')) return sendFile(res, join(root, 'vendor', 'onnxruntime'), path.slice(20));
  if (path.startsWith('/real-models/')) return sendFile(res, join(root, 'models'), path.slice(13));
  if (path.startsWith('/models/')) return sendFile(res, join(faceApi, 'model'), path.slice(8));
  return sendFile(res, pub, path.slice(1));
}

http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  handle(req, res).catch((e) => {
    const known = e instanceof UserError || e instanceof URIError;
    if (!known) console.error(e);
    if (res.headersSent) return res.end();
    res.writeHead(known ? e.status ?? 400 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: known ? e.message : 'Something failed on the server. Check the terminal for details.' }));
  });
}).listen(port, '127.0.0.1', () => console.log(`Attendance is running at http://localhost:${port}`));
