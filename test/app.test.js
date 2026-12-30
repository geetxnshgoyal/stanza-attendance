// The whole server without a network: requests go in, answers come out, and the database is a real Postgres in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { openApp } from '../app.js';
import { addresses, dateOf, timeOf } from '../db.js';
import { fill } from '../mail.js';
import { post } from './post.js';

const HOST = 'https://attendance.test', PASS = 'a long password', pic = 'data:image/jpeg;base64,/9j/4AAQ';
// 512 numbers of length 1. Different i are different people; apart is the distance from face(i).
const face = (i, apart = 0) => { const v = Array(512).fill(0); v[i] = 1 - apart ** 2 / 2; v[511] = Math.sqrt(1 - v[i] ** 2); return v; };
const readings = { n: 16, real: 0.95, paper: 0.02, screen: 0.03, device: 0, move: 1.2, seconds: 1.5 };
const ist = (day, time) => new Date(`${day}T${time}+05:30`);

async function begin(options) {
  const app = await openApp({ env: { SETUP_CODE: '12345678', ...options?.env } });
  const call = async (sid, method, path, body, headers = {}) => {
    const r = await app.fetch(new Request(HOST + path, { method, headers: { 'Content-Type': 'application/json', ...(sid ? { cookie: `sid=${sid}` } : {}), ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }));
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, sid: /sid=([\w-]{43})/.exec(r.headers.get('set-cookie') ?? '')?.[1], cookie: r.headers.get('set-cookie') };
  };
  const as = (sid) => async (method, path, body) => { const r = await call(sid, method, path, body); if (r.status !== 200) throw Object.assign(new Error(r.data.error), { status: r.status }); return r.data; };
  const { sid } = await call(null, 'POST', '/api/setup', { code: '12345678', name: 'Admin', email: 'admin@nst.test', password: PASS });
  const admin = as(sid), login = async (email, password = PASS) => call(null, 'POST', '/api/login', { email, password });
  const add = async (name, room, hostel_id, n, parent_email) => (await admin('POST', '/api/students', { name, room, hostel_id, parent_email, agree: true, descriptors: [face(n), face(n, 0.1)], photo: pic })).id;
  const [h1, h2, h3] = await admin('GET', '/api/hostels');
  return { app, call, as, admin, adminSid: sid, login, add, h1, h2, h3, store: app.store, end: () => app.store.close() };
}

test('only the setup code makes the first admin, and only once', async () => {
  const app = await openApp({ env: { SETUP_CODE: '12345678' } });
  const go = async (body) => (await app.fetch(new Request(`${HOST}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A', email: 'a@nst.test', password: PASS, ...body }) }))).status;
  assert.deepEqual([await go({ code: 'wrong' }), await go({}), await go({ code: '12345678', password: 'short' }), await go({ code: '12345678' }), await go({ code: '12345678', email: 'b@nst.test' })], [401, 401, 400, 200, 409]);
  const none = await openApp(); assert.equal((await none.fetch(new Request(`${HOST}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":""}' }))).status, 403);
  await app.store.close(); await none.store.close();
});

test('strangers see nothing, and a warden sees and does only what they may', async () => {
  const { app, call, as, admin, adminSid, login, add, h1, h2, end } = await begin(), asha = await add('Asha', '101', h1.id, 1), bala = await add('Bala', '201', h2.id, 2);
  for (const p of ['/api/day', '/api/students', '/api/hostels', '/api/settings', '/api/staff', '/api/export.csv?month=2026-12', `/api/students/${asha}/photo`]) assert.equal((await call(null, 'GET', p)).status, 401, p);
  assert.equal((await call(null, 'POST', '/api/mail', { date: '2026-12-01', ids: [asha] })).status, 401);
  assert.deepEqual((await call(null, 'GET', '/api/state')).data.me, null);
  await admin('POST', '/api/staff', { name: 'Warden', email: 'Warden@nst.test', password: PASS, hostel_id: h1.id });
  const w = await login('warden@NST.test'), warden = as(w.sid); assert.match(w.cookie, /HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200; Secure/);
  assert.deepEqual((await warden('GET', '/api/day')).students.map((s) => s.name), ['Asha']);
  assert.deepEqual((await warden('GET', `/api/month?month=${dateOf(new Date()).slice(0, 7)}`)).people.map((s) => s.name), ['Asha']);
  assert.ok(!(await warden('GET', `/api/export.csv?month=${dateOf(new Date()).slice(0, 7)}`)).includes('Bala'));
  assert.deepEqual((await warden('GET', '/api/hostels')).map((h) => h.name), ['Hostel 1']);
  assert.equal((await call(w.sid, 'GET', `/api/students/${asha}/photo`)).status, 200); assert.equal((await call(w.sid, 'GET', `/api/students/${bala}/photo`)).status, 404);
  for (const [m, p] of [['POST', '/api/students'], ['DELETE', `/api/students/${asha}`], ['PUT', `/api/students/${asha}/face`], ['PUT', '/api/settings'], ['PUT', '/api/attendance'], ['POST', '/api/staff'], ['POST', '/api/tablets'], ['GET', '/api/blocked']]) assert.equal((await call(w.sid, m, p)).status, 403, p);
  assert.equal((await call(adminSid, 'POST', '/api/logout', {}, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await app.fetch(new Request(`${HOST}/api/logout`, { method: 'POST', headers: { cookie: `sid=${adminSid}`, 'Content-Type': 'text/plain' }, body: '{}' }))).status, 415);
  const me = (await warden('GET', '/api/state')).me; await admin('DELETE', `/api/staff/${me.id}`);
  assert.equal((await call(w.sid, 'GET', '/api/day')).status, 401); // removed means signed out
  await assert.rejects(admin('DELETE', `/api/staff/${(await admin('GET', '/api/state')).me.id}`), /yourself/); await end();
});

test('guessing a password has to wait, and a new password ends the other sessions', async () => {
  const { call, adminSid, login, end } = await begin(), second = await login('admin@nst.test');
  const c = await call(adminSid, 'PUT', '/api/password', { old: PASS, password: 'another long one' }); assert.equal(c.status, 200);
  assert.deepEqual([(await call(adminSid, 'GET', '/api/day')).status, (await call(second.sid, 'GET', '/api/day')).status, (await call(c.sid, 'GET', '/api/day')).status], [401, 401, 200]);
  for (let i = 0; i < 5; i++) assert.equal((await login('admin@nst.test', 'guess')).status, 401);
  const w = await login('admin@nst.test', 'another long one'); assert.equal(w.status, 429); assert.match(w.data.error, /1 min/);
  assert.equal((await login('nobody@nst.test')).status, 401); await end();
});

test('an installed app stays signed in for a month, a browser for half a day', async () => {
  const { call, end } = await begin(), age = async (more) => /Max-Age=(\d+)/.exec((await call(null, 'POST', '/api/login', { email: 'admin@nst.test', password: PASS, ...more })).cookie)[1] / 3600;
  assert.deepEqual([await age({}), await age({ stay: true }), await age({ stay: 'yes' })], [12, 720, 12]); await end();
});

test('students: the same face or the same name in a room is refused, a removed one leaves no face behind', async () => {
  const { admin, add, h1, h2, store, end } = await begin(), id = await add('Asha Rao', '101', h1.id, 1, 'mother@home.test'), body = { name: 'Bala', room: '101', hostel_id: h1.id, agree: true, descriptors: [face(2)], photo: pic };
  const no = (more, why) => assert.rejects(admin('POST', '/api/students', { ...body, ...more }), why);
  await no({ agree: false }, /agreed/); await no({ name: ' asha  RAO ' }, /already registered/); await no({ descriptors: [face(1, 0.2)], hostel_id: h2.id }, /already registered to Asha Rao/);
  await no({ photo: 'data:text/html;base64,AAAA' }, /photo again/); await no({ descriptors: [Array(512).fill(0)] }, /not valid/); await no({ descriptors: [face(2), face(3)] }, /one person/); await no({ hostel_id: 99 }, /hostel/); await no({ parent_email: 'x' }, /email/);
  assert.equal((await admin('GET', '/api/students')).length, 1); // a refused one is not half saved
  assert.equal((await admin('POST', '/api/students', { ...body, descriptors: [face(1, 0.95)] })).alike, 'Asha Rao (room 101)');
  await admin('DELETE', `/api/students/${id}`);
  assert.deepEqual(await store.one`SELECT face, photo, parent_email FROM students WHERE id = ${id}`, { face: null, photo: null, parent_email: null });
  assert.equal(await add('Asha Rao', '101', h1.id, 1), id); await end(); // added again on the same day
});

test('a new photo replaces the old one, and the pages learn of it', async () => {
  const { app, admin, adminSid, add, h1, end } = await begin(), id = await add('Asha', '101', h1.id, 1), of = async () => [(await admin('GET', '/api/students'))[0].face, (await admin('GET', '/api/day')).students[0].face];
  const before = await of(); assert.match(before[0], /^[0-9a-f]{8}$/); assert.equal(before[0], before[1]);
  await admin('PUT', `/api/students/${id}/face`, { descriptors: [face(1, 0.3)], photo: 'data:image/jpeg;base64,/9j/4BBR' });
  const after = await of(); assert.notEqual(after[0], before[0]); assert.equal(after[0], after[1]);
  const r = await app.fetch(new Request(`${HOST}/api/students/${id}/photo?v=${after[0]}`, { headers: { cookie: `sid=${adminSid}` } })); assert.equal(Buffer.from(await r.arrayBuffer()).toString('base64'), '/9j/4BBR'); await end();
});

test('a pasted list is saved whole or not at all', async () => {
  const { admin, h1, end } = await begin(), row = { name: 'Asha', room: '101', hostel: 'hostel 2', parent_email: 'a@home.test' };
  await assert.rejects(admin('POST', '/api/students/import', { rows: [row, { ...row, name: 'Bala', hostel: 'Hostel 9' }] }), /Line 2: there is no hostel called "Hostel 9"/);
  assert.equal((await admin('GET', '/api/students')).length, 0);
  assert.deepEqual(await admin('POST', '/api/students/import', { rows: [row, { name: 'Bala', room: '5', hostel_id: h1.id }, row] }), { added: 2, known: 1 });
  assert.deepEqual((await admin('GET', '/api/students')).map((s) => [s.name, s.hostel, s.face]), [['Asha', 'Hostel 2', null], ['Bala', 'Hostel 1', null]]); await end();
});

test('attendance runs from the start to the end of the hostel\'s time, in India', async () => {
  const { admin, add, h1, store, end } = await begin(), id = await add('Asha', '101', h1.id, 1); await store.sql`UPDATE students SET joined = '2026-12-01'`;
  await admin('PUT', `/api/hostels/${h1.id}`, { name: 'Boys A', opens: '20:00', closes: '21:30' });
  await assert.rejects(admin('PUT', `/api/hostels/${h1.id}`, { name: 'Boys A', opens: '23:00', closes: '01:00' }), /same day/);
  const at = async (day, t) => (await store.day(day, null, ist('2026-12-15', t)))[0]?.status;
  assert.deepEqual([await at('2026-12-15', '19:59:59'), await at('2026-12-15', '20:00:00'), await at('2026-12-15', '21:30:00'), await at('2026-12-15', '21:30:01'), await at('2026-12-14', '09:00:00'), await at('2026-12-01', '09:00:00'), await at('2026-12-16', '09:00:00')], ['Not open yet', 'Not marked', 'Not marked', 'Absent', 'Absent', undefined, undefined]);
  await store.mark(id, ist('2026-12-15', '20:40:00')); await store.mark(id, ist('2026-12-15', '20:41:00')); await store.mark(id, ist('2026-12-15', '20:10:05')); // told late, but earlier
  assert.deepEqual((await store.day('2026-12-15', null, ist('2026-12-15', '22:00:00'))).map((s) => [s.status, s.at]), [['Marked', '20:10:05']]);
  await store.correct(id, '2026-12-15', '21:00'); await store.mark(id, ist('2026-12-15', '20:05:00')); assert.equal((await store.day('2026-12-15'))[0].at, '21:00:00'); // the admin's word stays
  assert.equal(dateOf(new Date('2026-12-15T18:29:59Z')), '2026-12-15'); assert.equal(dateOf(new Date('2026-12-15T18:30:00Z')), '2026-12-16');
  await store.sql`UPDATE students SET name = '=HYPERLINK("x")'`; assert.match(await store.csv('2026-12', null, ist('2026-12-15', '22:00:00')), /2026-12-15,Boys A,101,"'=HYPERLINK\(""x""\)",21:00:00,Marked,Yes/); await end();
});

test('a tablet learns only its hostel, reports marks, and forgets when disconnected', async () => {
  const { app, admin, add, h1, h2, store, end } = await begin(), asha = await add('Asha', '101', h1.id, 1), bala = await add('Bala', '201', h2.id, 2);
  await assert.rejects(admin('POST', '/api/tablets', { hostel_id: h1.id }), /bypass code/); await assert.rejects(admin('PUT', '/api/tablets/password', { password: '1234' }), /6 to 12/);
  await admin('PUT', '/api/tablets/password', { password: '482613' });
  const { id, code } = await admin('POST', '/api/tablets', { hostel_id: h1.id }), [kind, where, bearer] = code.split(' '); assert.deepEqual([kind, where], ['stanza2', HOST]); assert.ok(code.length < 135 - 40);
  const ask = async (body = {}, b = bearer) => { const r = await app.fetch(new Request(`${where}/api/tablet`, { method: 'POST', headers: { 'Content-Type': 'application/json', authorization: `Bearer ${b}` }, body: JSON.stringify({ told: [], list: '', about: { name: 'Lenovo Tab', locked: true }, ...body }) })); return { status: r.status, ...(await r.json()) }; };
  assert.deepEqual([(await ask({}, `${id}.wrong`)).status, (await ask({}, 'x')).status, (await ask({}, '')).status], [401, 401, 401]);
  const a = await ask(); assert.deepEqual([a.hostel, a.opens, a.closes, a.students.map((s) => [s.name, s.room]), a.marked], ['Hostel 1', '20:00', '22:00', [['Asha', '101']], []]);
  assert.ok(!JSON.stringify([a, await store.settings()]).includes('482613')); assert.equal(Buffer.from(a.students[0].face, 'base64').length, 2048);
  const now = Date.now(), b = await ask({ list: a.list, told: [{ student: asha, at: now, readings }, { student: 999, at: now, readings }, { student: 2 ** 40, at: now }, { student: asha, at: 'never' }, { refused: 'photo', student: null, at: now, readings: { ...readings, real: 0.1 } }, { refused: 'photo', student: null, at: now, readings: { real: '<b>' } }, { refused: {}, at: now }] });
  assert.equal(b.students, undefined); assert.deepEqual([b.marked, b.times], [[asha], [timeOf(new Date(now))]]);
  assert.deepEqual((await admin('GET', '/api/blocked')).map((x) => [x.reason, x.tries, x.hostel, x.detail.real]), [['photo', 2, 'Hostel 1', 0]]);
  await admin('PUT', `/api/students/${bala}`, { hostel_id: h1.id }); assert.equal((await ask({ list: a.list })).students.length, 2);
  assert.deepEqual((await admin('GET', '/api/tablets')).tablets.map((t) => [t.about.name, t.about.locked, t.hostel]), [['Lenovo Tab', true, 'Hostel 1']]);
  assert.ok(!JSON.stringify(await admin('GET', '/api/tablets')).includes('hash'));
  await admin('DELETE', `/api/tablets/${id}`); assert.equal((await ask()).removed, true); assert.equal((await ask()).status, 401);
  const late = await admin('POST', '/api/tablets', { hostel_id: h1.id }); await store.sql`UPDATE tablets SET made = now() - interval '16 minutes'`; assert.equal((await ask({}, late.code.split(' ')[2])).status, 401); await end();
});

test('parents of absent students get one email, whoever presses the button', async () => {
  const p = await post({ refuse: ['chitra@home.test'] }), { admin, as, login, add, h1, h2, store, end } = await begin({ env: { SMTP_HOST: 'localhost', SMTP_PORT: p.port, SMTP_USER: 'desk@nst.test', SMTP_PASS: 'secret' } }), id = {};
  for (const [i, n] of ['Asha', 'Bala', 'Chitra', 'Dev', 'Esha'].entries()) id[n] = await add(n, `${101 + i}`, n === 'Esha' ? h2.id : h1.id, i, n === 'Dev' ? '' : `${n.toLowerCase()}@home.test`);
  await store.sql`UPDATE students SET joined = '2026-12-01'`; await store.mark(id.Bala, ist('2026-12-15', '20:30:00'));
  await admin('PUT', '/api/settings', { mail_subject: 'About {name}', mail_text: 'Room {room}, {hostel}, {date}' }); await assert.rejects(admin('PUT', '/api/settings', { mail_text: 'Hi {parent}' }), /\{parent\} is not known/);
  await admin('POST', '/api/staff', { name: 'Warden', email: 'w@nst.test', password: PASS, hostel_id: h1.id }); const warden = as((await login('w@nst.test')).sid), ids = Object.values(id);
  const [a, b] = await Promise.all([warden('POST', '/api/mail', { date: '2026-12-15', ids }), warden('POST', '/api/mail', { date: '2026-12-15', ids })]);
  assert.deepEqual([a.sent + b.sent, p.to()], [1, ['asha@home.test']]); // Bala came, Chitra's address is refused, Dev has none, Esha lives in the other hostel
  assert.match(p.mails[0].text, /^Subject: About Asha/m); assert.match(p.mails[0].text, /Room 101, Hostel 1, 15 December 2026/);
  assert.deepEqual((await warden('GET', '/api/day?date=2026-12-15')).students.map((s) => [s.name, s.mail?.state ?? null]), [['Asha', 'sent'], ['Bala', null], ['Chitra', 'failed'], ['Dev', null]]);
  await admin('POST', '/api/mail', { date: '2026-12-15', ids }); assert.deepEqual(p.to(), ['asha@home.test', 'esha@home.test']);
  assert.equal((await admin('POST', '/api/mail', { date: dateOf(new Date(Date.now() - 864e5 * 40)), ids })).sent, 0); // before they joined
  p.state.password = 'changed'; const c = await admin('POST', '/api/mail', { date: '2026-12-14', ids }); assert.deepEqual([c.sent, c.failed], [0, 1]); assert.match(c.problem, /password/); p.close(); await end();
});

test('a tablet that has been silent since closing time is named before emails go out', async () => {
  const { app, admin, h1, h2, store, end } = await begin(); await admin('PUT', '/api/tablets/password', { password: '482613' });
  const { id } = await admin('POST', '/api/tablets', { hostel_id: h1.id }); await store.sql`UPDATE tablets SET seen = '2026-12-15T15:00:00Z'`; // half past eight, before it closed at ten
  assert.deepEqual((await app.tablets.silent('2026-12-15', null)).map((t) => t.hostel), ['Hostel 1']); assert.equal((await app.tablets.silent('2026-12-15', h2.id)).length, 0);
  await store.sql`UPDATE tablets SET seen = now() WHERE id = ${id}`; assert.equal((await app.tablets.silent('2026-12-15', null)).length, 0);
  const without = await begin(); await assert.rejects(without.admin('POST', '/api/mail', { date: '2026-12-15', ids: [1] }), /not connected yet/); await without.end(); await end();
});

test('Google lets in only people an admin has added, with a token Google has signed', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 }), part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const ask = async () => Response.json({ keys: [{ ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] });
  const token = (change = {}, head = {}, key = pair) => { const body = `${part({ alg: 'RS256', kid: 'k1', ...head })}.${part({ aud: 'ours', iss: 'https://securetoken.google.com/ours', exp: now + 60, auth_time: now, email: 'Warden@nst.test', email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...change })}`; return `${body}.${sign('RSA-SHA256', Buffer.from(body), key.privateKey).toString('base64url')}`; };
  const app = await openApp({ env: { SETUP_CODE: '1', FIREBASE_PROJECT_ID: 'ours' }, ask }); await app.store.sql`INSERT INTO staff (email, name, password, admin) VALUES ('warden@nst.test', 'W', '', false)`;
  const go = (path, body) => app.fetch(new Request(HOST + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const ok = await go('/api/google', { token: token() }); assert.equal(ok.status, 200); assert.match(ok.headers.get('set-cookie'), /^sid=[\w-]{43}; HttpOnly/);
  assert.equal((await go('/api/google', { token: token({ email: 'other@nst.test' }) })).status, 403); // Google knows them, we do not
  for (const [i, bad] of [token({ email_verified: false }), token({ aud: 'theirs' }), token({ iss: 'https://evil.test' }), token({ exp: now - 1 }), token({ auth_time: now - 3600 }), token({ firebase: { sign_in_provider: 'password' } }), token({}, {}, other), token({}, { alg: 'none' }), token({}, { kid: 'k2' }), token().replace(/\.[^.]*$/, '.'), 'x', '', null, {}].entries()) assert.equal((await go('/api/google', { token: bad })).status, 401, `bad token ${i}`);
  assert.equal((await go('/api/login', { email: 'warden@nst.test', password: '' })).status, 401); // no password is not an empty password
  await app.store.close();
});

test('addresses and the template', () => {
  assert.equal(addresses(' a@b.co ,c@d.in '), 'a@b.co, c@d.in'); assert.equal(addresses(''), null); for (const bad of ['a@b', 'a b', 'a@b.co\nBcc: x', '<a@b.co>']) assert.throws(() => addresses(bad), /email address/);
  assert.equal(fill('{name} {room} {other}', { name: '{room}', room: '$&' }), '{room} $& {other}');
});
