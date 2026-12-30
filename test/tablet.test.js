import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../public/real.js';
import '../public/qr.js';
import { openStore, dateOf, timeOf } from '../db.js';
import { openTablets, seal, unseal } from '../tablet.js';
import { openCable } from '../cable.js';

const rand = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const face = (n) => { const r = rand(n * 7919 + 1), d = Array.from({ length: 512 }, () => r() - 0.5), size = Math.hypot(...d); return d.map((v) => v / size); };
const photo = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(40)]).toString('base64')}`;
const readings = { n: 16, real: 0.95, paper: 0.02, screen: 0.03, device: 0, move: 1.2, seconds: 1.5 };
const add = (s, name, n) => s.register({ name, room: '101', agree: true, descriptors: [face(n)], photo }, true).id;
const day = (h, m, d = 30) => new Date(2026, 11, d, h, m);

// What the tablet does, in short: it knows its code and sends one encrypted question.
let door = 47100;
async function connect(s) {
  const port = door++, t = openTablets(s, port); t.savePassword('482613');
  const { id, code } = t.add(), [, , , short, secret] = code.split(' '), own = Buffer.from(short, 'base64url'), key = Buffer.from(secret, 'base64url');
  const raw = (bytes) => new Promise((ok) => { const c = net.connect(port, '127.0.0.1', () => c.write(bytes)), got = []; c.on('data', (d) => got.push(d)); c.on('close', () => ok(Buffer.concat(got))); c.on('error', () => ok(Buffer.concat(got))); });
  const ask = async (more = {}) => { const got = await raw(Buffer.concat([own, seal(key, own, 'ask', { ask: 'abc', told: [], list: '', about: { name: 'Test tablet', locked: true }, ...more })])); return got.length ? unseal(key, own, 'answer', got.subarray(4)) : null; };
  return { t, id, code, own, key, raw, ask, port };
}
const store = () => openStore(':memory:');

test('a mark from the tablet: once a day, the earliest one counts, and a correction stays', () => {
  const s = store(), id = add(s, 'Asha', 1), at = (d) => s.db.prepare('SELECT date, marked_at, corrected FROM attendance WHERE employee_id = ? ORDER BY date').all(id).map((r) => `${r.date} ${r.marked_at}${r.corrected ? ' corrected' : ''}`)[d];
  s.mark(id, day(9, 20), 0.5); s.mark(id, day(9, 20), 0.5); // told twice
  s.mark(id, day(11, 0), 0.5);
  assert.equal(at(0), '2026-12-30 09:20:00');
  s.mark(id, day(8, 50), 0.5); assert.equal(at(0), '2026-12-30 08:50:00'); // made earlier, told later
  s.mark(id, day(0, 1, 31), 0.5); assert.equal(at(1), '2026-12-31 00:01:00'); // a new day
  assert.equal(at(2), undefined);
  s.correct(id, '2026-12-30', '10:15', day(12, 0, 31)); s.mark(id, day(8, 40), 0.5); assert.equal(at(0), '2026-12-30 10:15:00 corrected');
  s.mark(999, day(9, 0), 0.5); // nobody the computer knows
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM attendance').get().n, 2);
  assert.equal(s.scan({ descriptor: face(1) }, day(12, 0, 31)).result, 'already'); // the portal sees the tablet's mark
});

test('a tablet connects with its code, learns the students and reports marks and refused faces', async () => {
  const s = store(), id = add(s, 'Asha', 1), { t, ask, id: tablet } = await connect(s);
  assert.equal(t.met(tablet), false);
  const first = await ask();
  assert.deepEqual([first.ask, first.students.map((x) => x.name), first.marked, first.level], ['abc', ['Asha'], [], 'normal']);
  const got = new Float32Array(new Uint8Array(Buffer.from(first.students[0].face, 'base64')).buffer);
  assert.ok(face(1).every((v, i) => Math.abs(v - got[i]) < 1e-5));
  assert.deepEqual([t.met(tablet), t.met(tablet, true)], [true, true]);
  const now = Date.now(), second = await ask({ list: first.list, told: [{ student: id, at: now, distance: 0.6, readings }, { refused: 'screen', student: null, at: now, readings: { ...readings, real: 0.1, screen: 0.9 } }] });
  assert.equal(second.students, undefined); // nothing new to learn
  assert.deepEqual(second.marked, [id]);
  assert.equal(s.todayList().marked[0].marked_at, timeOf(new Date(now)));
  assert.deepEqual(s.blockedList().map((b) => b.reason), ['screen']);
  assert.deepEqual([t.state().tablets[0].name, t.state().tablets[0].locked], ['Test tablet', true]);
  add(s, 'Bala', 2); assert.deepEqual((await ask({ list: first.list })).students.map((x) => x.name), ['Asha', 'Bala']);
  s.removeEmployee(id); assert.deepEqual((await ask({ list: first.list })).students.map((x) => x.name), ['Bala']);
  t.close();
});

test('one message the computer cannot use does not hold up the others', async () => {
  const s = store(), id = add(s, 'Asha', 1), { t, ask } = await connect(s), now = Date.now(), quiet = console.error; console.error = () => {};
  const a = await ask({ told: [{ refused: 'photo', student: 999, at: now, readings }, { student: 999, at: now, distance: 0.5, readings }, { refused: {}, student: id, at: now, readings }, { student: id, at: now, distance: 0.6, readings }] });
  console.error = quiet;
  assert.deepEqual(a.marked, [id]); assert.deepEqual(s.blockedList().map((b) => [b.reason, b.name]), [['photo', null]]);
  t.close();
});

test('strangers get no answer, and an answer cannot be used as a question', async () => {
  const s = store(); add(s, 'Asha', 1); const { t, own, key, raw } = await connect(s), body = { ask: 'x', told: [], about: {} };
  assert.equal((await raw(Buffer.from('GET / HTTP/1.1\r\n\r\n'))).length, 0);
  assert.equal((await raw(Buffer.concat([Buffer.alloc(8, 7), seal(key, own, 'ask', body)]))).length, 0); // an unknown tablet
  assert.equal((await raw(Buffer.concat([own, seal(Buffer.alloc(32, 1), own, 'ask', body)]))).length, 0); // the wrong key
  assert.equal((await raw(Buffer.concat([own, seal(key, own, 'answer', body)]))).length, 0);
  const changed = seal(key, own, 'ask', body); changed[30] ^= 1; assert.equal((await raw(Buffer.concat([own, changed]))).length, 0);
  assert.ok((await raw(Buffer.concat([own, seal(key, own, 'ask', body)]))).length > 0); // and still works afterwards
  t.close();
});

test('a tablet that is disconnected forgets everything at its next contact', async () => {
  const s = store(); add(s, 'Asha', 1); const { t, id, ask } = await connect(s);
  await ask(); t.remove(id); assert.equal(t.state().tablets[0].removed, true);
  assert.deepEqual(await ask(), { ask: 'abc', removed: true });
  assert.equal(t.state().tablets.length, 0); assert.equal(await ask(), null); // and the door is closed
  assert.throws(() => t.remove(id), /not found/);
});

test('the tablet password', () => {
  const s = store(), t = openTablets(s, door++);
  assert.throws(() => t.add(), /password first/);
  for (const bad of ['12345', '1234567890123', 'abcdef', undefined]) assert.throws(() => t.savePassword(bad), /6 to 12 digits/);
  t.savePassword('482613'); assert.equal(t.state().password, true);
  assert.ok(!JSON.stringify(s.db.prepare('SELECT * FROM settings').all()).includes('482613'));
  assert.equal(s.settings().tablet_password, undefined); // never sent to the settings page
  t.close();
});

test('students saved by the recogniser used before are listed, because the tablet cannot know them yet', () => {
  const s = store(), id = add(s, 'Asha', 1); add(s, 'Bala', 2);
  s.db.prepare("UPDATE faces SET model = 'dlib' WHERE employee_id = ?").run(id);
  const t = openTablets(s, door++); assert.deepEqual(t.state().unknown, ['Asha']); t.close();
});

test('the pairing code is a readable QR code', () => {
  // Checked with ZXing, the reader in the app, when this was written.
  const dots = (text, pattern) => createHash('sha256').update([...qr(text, pattern).matchAll(/M(\d+) (\d+)h1/g)].map((m) => m.slice(1).join()).join(' ')).digest('hex').slice(0, 16);
  const code = 'stanza1 192.168.1.20 4601 AAECAwQFBgc AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
  assert.deepEqual([0, 1, 2, 3].map((p) => dots(code, p)), ['410272eb972c736f', '6493c259bb5c911d', '3730fca8de7349be', '01a2db19e4cd302f']);
  assert.throws(() => qr('x'.repeat(135)), /Too long/);
});

test('the tablet uses the same limits for a real face as the pages', () => {
  const kt = readFileSync(new URL('../tablet/src/main/java/attendance/stanza/tablet/Real.kt', import.meta.url), 'utf8'), of = (name) => Number(new RegExp(`const val ${name} = ([\\d.]+)`).exec(kt)[1]);
  const { wander, usual, shut, open, blink, jerk, calm } = Real.LIMITS, still = kt.slice(kt.indexOf('object Calm')), calmOf = (name) => Number(new RegExp(`const val ${name} = ([\\d.]+)`).exec(still)[1]);
  assert.deepEqual(['WANDER', 'USUAL', 'SHUT', 'OPEN', 'BLINK_MS', 'JERK'].map(of), [wander, usual, shut, open, blink, jerk]);
  assert.deepEqual(['SHUT', 'OPEN', 'BLINK_MS', 'MOVED', 'SIDE', 'TIMES'].map(calmOf), [calm.shut, calm.open, calm.blink, calm.moved, calm.side, calm.times]);
  assert.ok(kt.includes(`if (level == "strict") ${Real.LEVELS.strict.real} to ${Real.LEVELS.strict.move} else ${Real.LEVELS.normal.real} to 1.0`));
});

// A pretend adb: a script that answers like the real one. says maps the start of a command to its answer.
function pretend(says, tablets = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'stanza-')), tool = join(folder, 'adb'), apk = join(folder, 'app.apk'); writeFileSync(apk, 'x');
  const usual = { devices: 'List of devices attached\nR52N\tdevice\n', 'shell for p': 'samsung\nSM-X200\n33\n13\narm64-v8a,armeabi-v7a\n', install: 'Performing Streamed Install\nSuccess\n', 'shell dumpsys': 'Current Device Policy Manager state:\n', 'shell dpm': 'Success: Device owner set to package attendance.stanza.tablet\n', 'shell am start': 'Starting: Intent { cmp=attendance.stanza.tablet/.MainActivity (has extras) }\n', 'shell input': '' };
  writeFileSync(tool, `#!/bin/sh\necho "$*" >> '${folder}/log'\n[ "$1" = -s ] && shift 2\ncase "$*" in\n${Object.entries({ ...says, ...usual, ...says }).map(([k, v]) => `"${k}"*) cat <<'END'\n${v.replace(/\n$/, '')}\nEND\n;;`).join('\n')}\nesac\n`); chmodSync(tool, 0o755);
  const c = openCable({ root: folder, apk, tool: () => tool, patience: 1, tablets: { state: () => ({ password: true }), add: () => ({ id: '00aa', code: 'stanza1 1.2.3.4 4601 a b' }), met: () => true, ...tablets } });
  return { c, log: () => readFileSync(join(folder, 'log'), 'utf8'), async run() { c.start(); for (let i = 0; i < 400 && !c.state().problem && c.state().step < 4; i++) await new Promise((r) => setTimeout(r, 20)); return c.state(); } };
}
const unix = { skip: process.platform === 'win32' && 'needs a shell' };

test('the cable setup installs, locks and connects the tablet', unix, async () => {
  const p = pretend({}), s = await p.run();
  assert.deepEqual({ ...s }, { step: 4, name: 'Samsung SM-X200', note: null, open: null, problem: null });
  assert.match(p.log(), /-s R52N install -r -g .*app\.apk\n[^]*dpm set-device-owner attendance\.stanza\.tablet\/\.Owner\n[^]*am start -a android\.intent\.action\.MAIN -c android\.intent\.category\.HOME -p attendance\.stanza\.tablet --es code 'stanza1 1\.2\.3\.4 4601 a b' --es ping 00aa/);
});

test('the cable setup says what is in the way', unix, async () => {
  const problem = async (says, tablets) => (await pretend(says, tablets).run()).problem;
  assert.match(await problem({ devices: 'List of devices attached\n' }), /No tablet found/);
  assert.match(await problem({ devices: 'List of devices attached\nA\tdevice\nB\tdevice\n' }), /More than one/);
  assert.match(await problem({ devices: 'List of devices attached\nA\tunauthorized\n' }), /tap Allow/);
  assert.match(await problem({ 'shell for p': 'acer\nOld\n24\n7.0\narm64-v8a\n' }), /Android 7\.0/);
  assert.match(await problem({ 'shell for p': 'acer\nChrome\n33\n13\nx86_64\n' }), /Intel/);
  assert.match(await problem({ install: 'adb: failed to install app.apk: Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n' }), /full/);
  assert.match(await problem({ install: 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]\n' }), /different key/);
  assert.match(await problem({ install: 'Failure [SOMETHING_NEW]\n' }), /SOMETHING_NEW/);
  assert.match(await problem({}, { met: () => false }), /same Wi-Fi/);
  assert.throws(() => pretend({}, { state: () => ({ password: false }) }).c.start(), /password first/);
});

test('a tablet with an account is connected but reported as not locked, and one locked before is fine', unix, async () => {
  const some = 'java.lang.IllegalStateException: Not allowed to set the device owner because there are already some accounts on the device\n', accounts = await pretend({ 'shell dpm': some, 'shell dumpsys account': 'User UserInfo{0:Owner}:\n  Accounts: 1\n    Account {name=a, type=com.google}\n' }).run();
  assert.equal(accounts.step, 4); assert.match(accounts.open, /account/);
  const starting = pretend({ 'shell dpm': some, 'shell dumpsys account': '  Accounts: 0\n' }), soon = await starting.run(); // it says so too while it is still starting, so it is asked again
  assert.equal(soon.step, 4); assert.equal(starting.log().match(/set-device-owner/g).length, 2);
  const before = pretend({ 'shell dumpsys': 'Device Owner: \n    admin=ComponentInfo{attendance.stanza.tablet/attendance.stanza.tablet.Owner}\n' }), again = await before.run();
  assert.deepEqual([again.step, again.open], [4, null]); assert.ok(!before.log().includes('set-device-owner'));
  const loose = await pretend({}, { met: (id, locked) => !locked }).run(); assert.equal(loose.step, 4); assert.match(loose.open, /lock is not on/);
  const other = await pretend({ 'shell dpm': 'Trying to set the device owner (a/b), but device owner (com.other/.X) is already set.\n' }).run(); assert.match(other.open, /already manages/);
});

test('days are the computer\'s days', () => assert.equal(dateOf(new Date(2026, 11, 30, 23, 59)), '2026-12-30'));

test('a tablet that leaves tells its last marks and is gone from the list', async () => {
  const s = store(); const id = add(s, 'Asha', 1); const { t, ask } = await connect(s), about = { name: 'Test tablet', locked: true, gone: true }, now = Date.now();
  await ask(); assert.equal(t.state().tablets.length, 1);
  await ask({ about, told: Array.from({ length: 100 }, () => ({ refused: 'photo', student: null, at: now, readings })) }); assert.equal(t.state().tablets.length, 1); // there is more to come
  assert.deepEqual(await ask({ about, told: [{ student: id, at: now, distance: 0.6, readings }] }), { ask: 'abc', removed: true });
  assert.equal(t.state().tablets.length, 0); assert.equal(s.db.prepare('SELECT COUNT(*) n FROM attendance').get().n, 1); t.close(); s.close();
});
