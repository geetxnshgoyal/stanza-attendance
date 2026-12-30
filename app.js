// The API, as one function from a request to an answer. server.js runs it here and api/index.js at Vercel.
import { UserError, checkDate, dateOf, openStore } from './db.js';
import { openStaff } from './staff.js';
import { openTablets } from './tablet.js';
import { openMail } from './mail.js';
import { openGoogle } from './google.js';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export async function openApp({ url = null, folder, env = {}, mail: more, ask } = {}) {
  const store = await openStore(url, folder), staff = openStaff(store), tablets = openTablets(store), mail = openMail(store, env, more), google = openGoogle(env, ask);
  const cookie = ({ token, seconds }, safe) => ({ 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}${safe ? '; Secure' : ''}` });
  const signIn = (session, safe) => json({ ok: true }, 200, cookie(session, safe));

  const open = {
    'GET /api/state': async ({ me }) => ({ company: (await store.settings()).company, needsSetup: !me && await staff.needsSetup(), me, today: dateOf(new Date()), google: google.page }),
    'POST /api/setup': async ({ body, from, safe }) => signIn(await staff.setup(body, env.SETUP_CODE, from), safe),
    'POST /api/login': async ({ body, from, safe }) => signIn(await staff.login(body, from), safe),
    'POST /api/google': async ({ body, safe }) => signIn(await staff.known(await google.email(body.token), body.stay), safe),
    'POST /api/logout': async ({ token, safe }) => { await staff.end(token); return json({ ok: true }, 200, cookie({ token: '', seconds: 0 }, safe)); },
    'POST /api/tablet': ({ body, req }) => tablets.answer(/^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1], body),
  };
  // Everyone with a login. only: the one hostel this person may see, or null for all.
  const signed = {
    'GET /api/day': async ({ query, only }) => { const date = checkDate(query.get('date') ?? dateOf(new Date())); return { students: await store.day(date, only), silent: await tablets.silent(date, only), mail: mail.ready }; },
    'GET /api/month': ({ query, only }) => store.month(query.get('month'), only),
    'GET /api/export.csv': async ({ query, only }) => new Response(await store.csv(query.get('month'), only), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="attendance-${query.get('month')}.csv"` } }),
    'GET /api/hostels': async ({ only }) => (await store.hostels()).filter((h) => !only || h.id === only),
    'GET /api/students/:id/photo': async ({ id, only }) => { const jpeg = await store.photo(Number(id), only); if (!jpeg) throw new UserError('No photo.', 404); return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=604800' } }); },
    'GET /api/mail': async () => { const { mail_subject, mail_text, company } = await store.settings(); return { ready: mail.ready, mail_subject, mail_text, company }; },
    'POST /api/mail': ({ body, me }) => mail.send(body, me),
    'PUT /api/password': async ({ body, me, safe }) => signIn(await staff.change(me, body), safe),
  };
  const admin = {
    'GET /api/students': () => store.students(),
    // The admin vouches for the face, in a photo or at the camera.
    'POST /api/students': ({ body }) => store.register(body),
    'POST /api/students/import': ({ body }) => store.importStudents(body.rows),
    'PUT /api/students/:id': ({ id, body }) => store.updateStudent(Number(id), body),
    'DELETE /api/students/:id': ({ id }) => store.removeStudent(Number(id)),
    'PUT /api/students/:id/face': ({ id, body }) => store.saveFace(Number(id), body),
    'PUT /api/attendance': ({ body }) => store.correct(Number(body.student_id), body.date, body.at),
    'GET /api/blocked': () => store.blockedList(),
    'GET /api/settings': async () => ({ ...(await store.settings()), mail_from: mail.ready ? mail.from : null }),
    'PUT /api/settings': ({ body }) => store.saveSettings(body),
    'POST /api/hostels': ({ body }) => store.saveHostel(null, body),
    'PUT /api/hostels/:id': ({ id, body }) => store.saveHostel(Number(id), body),
    'DELETE /api/hostels/:id': ({ id }) => store.removeHostel(Number(id)),
    'GET /api/staff': () => staff.list(),
    'POST /api/staff': ({ body }) => staff.add(body),
    'PUT /api/staff/:id/password': ({ id, body }) => staff.reset(Number(id), body.password),
    'DELETE /api/staff/:id': ({ id, me }) => staff.remove(Number(id), me),
    'GET /api/tablets': () => tablets.state(),
    'POST /api/tablets': ({ body, url: u }) => tablets.add(Number(body.hostel_id), u.origin),
    'DELETE /api/tablets/:id': ({ id }) => tablets.remove(id),
    'PUT /api/tablets/password': ({ body }) => tablets.savePassword(body.password),
    'POST /api/mail/test': ({ me }) => mail.test(me),
  };

  async function readBody(req) {
    if (!/^application\/json/.test(req.headers.get('content-type') ?? '')) throw new UserError('Send JSON.', 415);
    let size = 0; const parts = [];
    for await (const c of req.body ?? []) { if ((size += c.length) > 400_000) throw new UserError('Request is too large.', 413); parts.push(c); }
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { throw new UserError('Send valid JSON.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError('Send a JSON object.');
    return body;
  }

  async function answer(req) {
    const u = new URL(req.url), origin = req.headers.get('origin');
    if (origin && origin !== u.origin) throw new UserError('Request blocked.', 403); // another website
    const path = u.pathname, id = /^\/api\/(?:students|hostels|staff|tablets)\/(\d+|[0-9a-f]{16})(?=\/|$)/.exec(path)?.[1], key = `${req.method} ${id ? path.replace(`/${id}`, '/:id') : path}`;
    const has = (list) => Object.hasOwn(list, key), fn = [open, signed, admin].find(has)?.[key];
    if (!fn) throw new UserError('Not found.', 404);
    const token = /(?:^|;\s*)sid=([\w-]{43})(?:;|$)/.exec(req.headers.get('cookie') ?? '')?.[1], me = await staff.who(token);
    if (!has(open) && !me) throw new UserError('Sign in first.', 401);
    if (has(admin) && !me.admin) throw new UserError('Only an admin can do this.', 403);
    const body = req.method === 'GET' ? {} : await readBody(req);
    const out = await fn({ req, url: u, query: u.searchParams, id, body, me, token, only: me?.hostel_id ?? null, safe: u.protocol === 'https:', from: req.headers.get('x-real-ip') ?? 'here' });
    return out instanceof Response ? out : json(out && !(out instanceof Array && !out.length && req.method !== 'GET') ? out : { ok: true });
  }
  async function fetch(req) {
    try { return await answer(req); } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      return e instanceof UserError ? json({ error: e.message }, e.status) : json({ error: 'Something failed on the server. Try again in a moment.' }, 500);
    }
  }
  return { fetch, store, staff, tablets, mail };
}
