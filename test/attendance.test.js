import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../db.js';

// A face as the recogniser gives it: 512 numbers of length 1. Different i are different people; apart is the distance from face(i).
const face = (i, apart = 0) => { const v = Array(512).fill(0); v[i] = 1 - apart ** 2 / 2; v[511] = Math.sqrt(1 - v[i] ** 2); return v; };
const look = (i, apart) => ({ descriptor: face(i, apart) });
// The same from the recogniser used before: 128 numbers.
const dated = (i, apart = 0) => Array.from({ length: 128 }, (_, k) => (k === i ? 0.6 : 0) + (k === 127 ? apart : 0));
const pic = 'data:image/jpeg;base64,/9j/4AAQ';
const at = (s) => new Date(s);
function setup() {
  const s = openStore(':memory:');
  const { id } = s.addEmployee({ room: '305', name: 'Asha', joined: '2026-12-01' });
  s.saveFace(id, { descriptors: [face(0), face(0, 0.05), face(0, 0.1)], photo: pic });
  return { s, id };
}

test('first scan marks attendance and later scans change nothing', () => {
  const { s } = setup();
  const a = s.scan(look(0), at('2026-12-28T09:25:00'));
  assert.deepEqual([a.result, a.name, a.marked_at], ['marked', 'Asha', '09:25:00']);
  const b = s.scan(look(0), at('2026-12-28T18:31:00'));
  assert.deepEqual([b.result, b.marked_at], ['already', '09:25:00']);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM scans').get().n, 1);
  const t = s.todayList(at('2026-12-28T19:00:00'));
  assert.deepEqual([t.total, t.marked.length, t.marked[0].name], [1, 1, 'Asha']);
});

test('a database from the In/Out version keeps its attendance', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'att-')), 'a.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE employees (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '', joined TEXT NOT NULL, left_on TEXT);
    CREATE TABLE attendance (employee_id INTEGER NOT NULL REFERENCES employees(id), date TEXT NOT NULL, in_time TEXT NOT NULL, out_time TEXT, status TEXT NOT NULL CHECK (status IN ('Present','Late','Half day')), corrected INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (employee_id, date));
    INSERT INTO employees VALUES (1,'E1','Asha','','2026-12-01',NULL);
    INSERT INTO attendance VALUES (1,'2026-12-28','09:25:00','12:00:00','Half day',0);`);
  old.close();
  for (let i = 0; i < 2; i++) { const s = openStore(file); assert.deepEqual([s.day('2026-12-28')[0].marked_at, s.day('2026-12-28')[0].status], ['09:25:00', 'Present']); s.correct(1, '2026-12-27', '10:00'); assert.ok(!('department' in s.employees()[0])); s.close(); }
});

test('a new day starts a new row', () => {
  const { s } = setup();
  s.scan(look(0), at('2026-12-28T09:25:00'));
  assert.equal(s.scan(look(0), at('2026-12-29T09:25:00')).result, 'marked');
});

test('one mark a day, from midnight to midnight', () => {
  const { s, id } = setup(), rows = () => s.db.prepare('SELECT date, marked_at FROM attendance ORDER BY date').all().map((r) => `${r.date} ${r.marked_at}`);
  const said = ['2026-12-30T00:00:00', '2026-12-30T00:00:01', '2026-12-30T12:00:00', '2026-12-30T23:59:59.999', '2026-12-31T00:00:00', '2026-12-31T23:59:59.999', '2027-01-01T00:00:00.001', '2027-01-01T09:00:00'].map((t) => s.scan(look(0), at(t)).result);
  assert.deepEqual(said, ['marked', 'already', 'already', 'already', 'marked', 'already', 'marked', 'already']);
  assert.deepEqual(rows(), ['2026-12-30 00:00:00', '2026-12-31 00:00:00', '2027-01-01 00:00:00']);
  assert.throws(() => s.db.prepare("INSERT INTO attendance (employee_id, date, marked_at, status) VALUES (?, '2026-12-30', '10:00:00', 'Present')").run(id), /UNIQUE/); // the database itself refuses a second one
  assert.deepEqual(['2027-01-01T23:59:59', '2027-01-02T00:00:00'].map((t) => s.todayList(at(t)).marked.length), [1, 0]);
});

test('removed and added again on the same day is still one mark', () => {
  const { s, id } = setup(), now = at('2026-12-28T11:00:00'), again = (t) => s.register({ name: 'asha', room: '305', agree: true, descriptors: [face(0)], photo: pic }, true, at(t));
  s.scan(look(0), at('2026-12-28T09:25:00'));
  s.removeEmployee(id, now);
  assert.equal(again('2026-12-28T11:05:00').id, id);
  assert.deepEqual([s.scan(look(0), at('2026-12-28T12:00:00')).result, s.day('2026-12-28', now).length], ['already', 1]);
  s.removeEmployee(id, now);
  assert.notEqual(again('2026-12-29T09:00:00').id, id); // on another day it may be a new student with the same name
  assert.equal(s.scan(look(0), at('2026-12-29T09:01:00')).result, 'marked');
});

test('grace period decides Late', () => {
  const { s } = setup();
  s.scan(look(0), at('2026-12-28T09:40:30')); s.scan(look(0), at('2026-12-29T09:41:00'));
  assert.equal(s.day('2026-12-28')[0].status, 'Present');
  assert.equal(s.day('2026-12-29')[0].status, 'Late');
});

test('strangers and lookalikes are refused', () => {
  const { s } = setup();
  assert.equal(s.scan(look(5)).result, 'unknown');
  const b = s.addEmployee({ room: '305', name: 'Bala' });
  assert.throws(() => s.saveFace(b.id, { descriptors: [face(0), face(0), face(0)], photo: pic }), /already registered to Asha/);
});

test('a new student who looks like someone else is sent to the admin, who can still add them', () => {
  const { s } = setup(), add = (name, f, isAdmin) => s.register({ name, room: '305', agree: true, descriptors: [f, f, f], photo: pic }, isAdmin), count = () => s.employees().length, before = count();
  for (const isAdmin of [false, true]) assert.throws(() => add('Bala', face(0, 0.7), isAdmin), /already registered to Asha/); // the same face
  assert.throws(() => add('Bala', face(0, 0.95), false), /looks like Asha.*ask your admin/);
  assert.equal(count(), before); // nothing is left behind by a refusal
  assert.equal(add('Bala', face(0, 0.95), true).alike, 'Asha');
  assert.equal(add('Chitra', face(5), false).alike, null);
  assert.deepEqual([face(0), face(0, 0.95), face(5)].map((descriptor) => s.scan({ descriptor }).name), ['Asha', 'Bala', 'Chitra']); // and each is still told apart
});

test('absent, weekly off, before joining and future days', () => {
  const { s } = setup();
  const d = Object.fromEntries(s.month('2026-12', at('2026-12-29T10:00:00')).people[0].days.map((x) => [x.date, x.status]));
  assert.equal(d['2026-12-28'], 'Absent');
  assert.equal(d['2026-12-27'], 'Off');
  assert.equal(d['2026-12-29'], 'Not marked yet');
  assert.equal(d['2026-12-30'], '');
  assert.deepEqual(s.month('2026-11', at('2026-12-29T10:00:00')).people, []);
});

test('removing someone erases the face and keeps history', () => {
  const { s, id } = setup();
  s.scan(look(0), at('2026-12-28T09:25:00'));
  s.removeEmployee(id, at('2026-12-29T10:00:00'));
  assert.equal(s.db.prepare('SELECT (SELECT COUNT(*) FROM faces) + (SELECT COUNT(*) FROM photos) n').get().n, 0);
  assert.equal(s.scan(look(0)).result, 'unknown');
  assert.equal(s.day('2026-12-28')[0].marked_at, '09:25:00');
});

test('corrections are validated and marked', () => {
  const { s, id } = setup();
  const now = at('2026-12-29T10:00:00');
  assert.throws(() => s.correct(id, '2026-12-28', '25:00', now), /valid time/);
  assert.throws(() => s.correct(id, '2026-12-31', '10:00', now), /not happened/);
  s.correct(id, '2026-12-28', '09:30', now);
  const [r] = s.day('2026-12-28', now);
  assert.deepEqual([r.corrected, r.marked_at, r.status], [true, '09:30:00', 'Present']);
});

test('CSV cells cannot run as formulas', () => {
  const s = openStore(':memory:');
  s.addEmployee({ room: '305', name: '=HYPERLINK("x")', joined: '2026-12-28' });
  assert.match(s.csv('2026-12', at('2026-12-29T10:00:00')), /"'=HYPERLINK\(""x""\)"/);
});

test('registering, and room-mates', () => {
  const { s } = setup();
  const me = { room: '305', name: 'Bala', agree: true, photo: pic, descriptors: [face(1), face(1), face(1)] };
  assert.throws(() => s.register({ ...me, agree: false }), /Agree/);
  assert.throws(() => s.register({ ...me, name: ' asha ' }), /Asha|asha in room 305 is already registered/i);
  assert.throws(() => s.register({ ...me, descriptors: [face(0), face(0), face(0)] }), /already registered to Asha/);
  assert.throws(() => s.register({ ...me, room: ' ' }), /room number/);
  assert.equal(s.employees().length, 1); // a refused face leaves nobody half added
  assert.throws(() => s.register({ ...me, photo: 'data:text/html;base64,AAAA' }), /photo again/);
  s.register(me); // same room as Asha
  assert.deepEqual([s.scan(look(1)).name, s.scan(look(1)).room], ['Bala', '305']);
  s.register({ ...me, name: 'Asha', room: '412', descriptors: [face(4)] }); // same name, another room
  // Added by the admin without a face: registering completes that student.
  const c = s.addEmployee({ room: '101', name: 'Chitra' });
  assert.equal(s.register({ room: '101', name: 'chitra', agree: true, photo: pic, descriptors: [face(2)] }).id, c.id);
  s.saveSettings({ self_register: false });
  assert.throws(() => s.register({ ...me, name: 'Dev', descriptors: [face(6)] }), /Ask your admin/);
  s.register({ ...me, name: 'Dev', descriptors: [face(6)] }, true); // an admin still can
});

test('two students cannot be renamed into each other', () => {
  const { s, id } = setup();
  const b = s.addEmployee({ room: '305', name: 'Bala' });
  assert.throws(() => s.updateEmployee(b.id, { name: 'ASHA' }), /already registered/);
  s.updateEmployee(id, { room: 'A 12' }); // changing your own room is fine
  assert.equal(s.employees().find((e) => e.id === id).room, 'A 12');
});

test('a database from the USN version keeps students, faces and attendance', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'att-')), 'a.db'), old = new DatabaseSync(file);
  old.exec(`CREATE TABLE employees (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, joined TEXT NOT NULL, left_on TEXT);
    CREATE TABLE faces (id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, descriptor TEXT NOT NULL);
    CREATE TABLE attendance (employee_id INTEGER NOT NULL REFERENCES employees(id), date TEXT NOT NULL, marked_at TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('Present','Late')), corrected INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (employee_id, date));
    CREATE TABLE blocked (id INTEGER PRIMARY KEY, employee_id INTEGER REFERENCES employees(id), at TEXT NOT NULL, reason TEXT NOT NULL, score REAL);
    INSERT INTO employees VALUES (1,'305','Asha','2026-12-01',NULL), (2,'306','Bala','2026-12-01',NULL);
    INSERT INTO faces VALUES (1,1,'${JSON.stringify(dated(0))}'), (2,2,'${JSON.stringify(dated(1))}');
    INSERT INTO attendance VALUES (1,'2026-12-28','09:25:00','Present',0);
    INSERT INTO blocked VALUES (1,2,'2026-12-28 09:30:00','slow',0.8);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO settings VALUES ('match_distance','0.5'), ('company','"Stanza"');`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const s = openStore(file);
    assert.deepEqual(s.employees().map((e) => [e.id, e.room, e.name, e.faces]), [[1, '305', 'Asha', 1], [2, '306', 'Bala', 1]]);
    assert.equal(s.day('2026-12-28')[0].marked_at, '09:25:00');
    assert.deepEqual([s.blockedList()[0].name, s.blockedList()[0].tries], ['Bala', 1]);
    assert.equal(s.db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.deepEqual([s.settings().matching, s.settings().company, s.raw('match_distance')], ['normal', 'Stanza', undefined]);
    assert.equal(s.match({ ...look(7), old: dated(1) }).name, 'Bala'); // still known by the numbers saved before
    assert.throws(() => s.db.exec('INSERT INTO faces (employee_id, descriptor) VALUES (99, 1)'), /FOREIGN KEY/);
    s.updateEmployee(2, { room: '305' }); s.updateEmployee(2, { room: '306' }); // rooms can now be shared
    s.close();
  }
});

test('refused faces are logged, and repeats join the last row', () => {
  const { s, id } = setup();
  s.block(id, 'screen', 0.1, '{"real":0.1}', at('2026-12-28T09:25:00'));
  s.block(id, 'screen', 0.2, '{"real":0.2}', at('2026-12-28T09:30:00'));
  assert.deepEqual({ ...s.blockedList()[0] }, { at: '2026-12-28 09:30:00', reason: 'screen', score: 0.2, detail: '{"real":0.2}', tries: 2, name: 'Asha', room: '305' });
  s.block(null, 'screen', 0.1, null, at('2026-12-28T09:31:00')); // a face that matched nobody
  s.block(id, 'photo', 0.1, null, at('2026-12-28T09:32:00'));
  s.block(id, 'photo', 0.1, null, at('2026-12-28T10:30:00')); // much later
  assert.deepEqual(s.blockedList().map((r) => [r.name, r.reason, r.tries]), [['Asha', 'photo', 1], ['Asha', 'photo', 1], [null, 'screen', 1], ['Asha', 'screen', 2]]);
});

// A database whose faces were saved by the recogniser used before, as all were until December 2026.
function before(limit) {
  const file = join(mkdtempSync(join(tmpdir(), 'att-')), 'a.db'), old = new DatabaseSync(file);
  old.exec(`CREATE TABLE employees (id INTEGER PRIMARY KEY, room TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE, joined TEXT NOT NULL, left_on TEXT);
    CREATE TABLE faces (id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, descriptor TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO settings VALUES ('match_distance','${limit}');
    INSERT INTO employees VALUES (1,'305','Asha','2026-12-01',NULL), (2,'305','Bala','2026-12-01',NULL);`);
  for (const id of [1, 2]) for (const apart of [0, 0.02]) old.prepare('INSERT INTO faces (employee_id, descriptor) VALUES (?, ?)').run(id, JSON.stringify(dated(id, apart)));
  old.close();
  return openStore(file);
}

test('students saved before are recognised at once and then known by the better recogniser', () => {
  const s = before(0.46), kinds = () => s.db.prepare('SELECT employee_id id, model, COUNT(*) n FROM faces GROUP BY 1, 2 ORDER BY 1, 2').all().map((r) => `${r.id} ${r.model} ${r.n}`);
  assert.equal(s.scan(look(7)).result, 'unknown'); // the two kinds of numbers are never compared with each other
  assert.deepEqual([s.hasOld(), kinds()], [true, ['1 dlib 2', '2 dlib 2']]);
  const a = s.scan({ ...look(7), old: dated(1, 0.2) }, at('2026-12-30T09:25:00'));
  assert.deepEqual([a.result, a.name], ['marked', 'Asha']);
  assert.deepEqual(kinds(), ['1 dlib 2', '1 ir101 1', '2 dlib 2']);
  assert.equal(s.scan(look(7), at('2026-12-31T09:25:00')).name, 'Asha'); // now without the old numbers
  assert.equal(s.scan({ ...look(8), old: dated(1) }).result, 'unknown'); // and the old ones no longer count for her
  const b = s.scan({ ...look(8), old: dated(2, 0.45) }, at('2026-12-30T09:26:00')); // Bala, but only just
  assert.deepEqual([b.name, s.hasOld()], ['Bala', true]); // marked, not learnt
  s.scan({ ...look(8), old: dated(2, 0.1) }, at('2026-12-30T09:27:00')); // clear the second time
  assert.deepEqual([s.hasOld(), s.match(look(8)).name, s.match(look(7)).name], [false, 'Bala', 'Asha']);
});

test('a face saved before cannot be registered again under another name', () => {
  const s = before(0.46), me = { name: 'Chitra', room: '101', agree: true, photo: pic, descriptors: [face(7)] };
  assert.throws(() => s.register({ ...me, old: dated(1, 0.1) }), /already registered to Asha/);
  assert.throws(() => s.register({ ...me, old: dated(1, 0.38) }), /looks like Asha/);
  assert.throws(() => s.register({ ...me, descriptors: [dated(3)] }), /Reload this page/); // from a page opened before the change
  s.register({ ...me, old: dated(3) });
  assert.equal(s.match(look(7)).name, 'Chitra');
  s.saveFace(1, { descriptors: [face(9)], photo: pic }, true); // a new photo from the admin replaces everything saved before
  assert.equal(s.db.prepare('SELECT GROUP_CONCAT(model) m FROM faces WHERE employee_id = 1').get().m, 'ir101');
});

test('the face matching setting carries over', () => {
  assert.deepEqual([0.42, 0.46, 0.5].map((v) => before(v).settings().matching), ['strict', 'normal', 'relaxed']);
  const s = before(0.46), pass = (apart) => { s.saveFace(1, { descriptors: [face(1)], photo: pic }, true); return s.match(look(1, apart))?.name; };
  assert.deepEqual([1.05, 1.09, 1.2].map(pass), ['Asha', undefined, undefined]);
  s.saveSettings({ matching: 'strict' }); assert.deepEqual([0.98, 1.05].map(pass), ['Asha', undefined]);
  s.saveSettings({ matching: 'relaxed' }); assert.equal(pass(1.09), 'Asha');
  assert.throws(() => s.saveSettings({ matching: '0.46' }), /face matching/);
});

test('face numbers that no face can have are refused', () => {
  const { s } = setup(), zero = Array(512).fill(0);
  for (const descriptor of [zero, face(0).map((v) => v / 2), face(0).slice(1), [...zero.slice(1), NaN], null, 'x', dated(0)]) assert.throws(() => s.scan({ descriptor }), /Reload this page/);
  assert.throws(() => s.scan({ ...look(5), old: [1, 2] }), /Reload this page/);
});
