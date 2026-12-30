// What is stored, and the attendance rules. No HTTP in here, so it can be tested on its own.
import { openPg } from './pg.js';

export const ZONE = 'Asia/Kolkata'; // the hostels' time, wherever the server runs
export const DEFAULTS = {
  company: 'Newton School of Technology × Stanza Living',
  matching: 'normal', // how alike two faces must be: 'strict', 'normal' or 'relaxed'
  real_check: 'normal', // how sure the tablet must be that a face is real: 'normal', 'strict' or 'off'
  mail_subject: 'No attendance for {name} on {date}',
  mail_text: 'Dear parent,\n\n{name} (Room {room}, {hostel}) did not mark attendance on {date}.\n\nIf you know the reason, or have a question, please reply to this email.\n\nRegards,\n{company}',
};

const parts = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const local = (d) => Object.fromEntries(parts.formatToParts(d).map((p) => [p.type, p.value]));
export const dateOf = (d) => { const p = local(d); return `${p.year}-${p.month}-${p.day}`; };
export const timeOf = (d) => { const p = local(d); return `${p.hour}:${p.minute}:${p.second}`; };
const pad = (n) => String(n).padStart(2, '0');
const distance = (a, b) => { let t = 0; for (let i = 0; i < a.length; i++) t += (a[i] - b[i]) ** 2; return Math.sqrt(t); };
const mean = (list) => list[0].map((_, i) => list.reduce((t, d) => t + d[i], 0) / list.length);
const unit = (d) => { const n = Math.hypot(...d); return d.map((v) => v / n); };
export const toBytes = (d) => Buffer.from(new Float32Array(d).buffer);
export const toNumbers = (b) => { const own = Uint8Array.from(b); return Array.from(new Float32Array(own.buffer)); };

// How far apart two faces may be. same: clearly the same face, alike: needs the admin's eye, one: looks at one person.
const FACE = { size: 512, same: 0.8, alike: 1.07, one: 1.11 };

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const tidy = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');

// Up to three addresses, as typed: "mother@example.com, father@example.com". Null when there is none.
export function addresses(text) {
  const list = String(text ?? '').split(/[\s,;]+/).filter(Boolean);
  if (list.length > 3 || list.some((a) => a.length > 200 || !/^[^@<>"(),:;\\]+@([a-z0-9-]+\.)+[a-z0-9-]{2,}$/i.test(a))) throw new UserError('Enter an email address like name@example.com. Separate two addresses with a comma.');
  return [...new Set(list)].join(', ') || null;
}
export function checkDate(date) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date ?? '') || new Date(`${date}T12:00:00Z`).toJSON()?.slice(0, 10) !== date) throw new UserError('Enter a valid date.');
  return date;
}
const checkTime = (t) => { if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(t ?? '')) throw new UserError('Enter a valid time.'); return t.length === 5 ? `${t}:00` : t; };
const checkId = (id) => { if (!Number.isInteger(id) || id < 1 || id > 2 ** 31 - 1) throw new UserError('Not found.', 404); return id; };

const SCHEMA = `
  BEGIN;
  SELECT pg_advisory_xact_lock(4601); -- two servers may start at the same moment
  CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS hostels (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    opens time NOT NULL DEFAULT '20:00', -- the tablet marks attendance between these two, every day
    closes time NOT NULL DEFAULT '22:00',
    CHECK (opens < closes)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS hostels_name ON hostels (lower(name));
  CREATE TABLE IF NOT EXISTS students (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    room text NOT NULL,
    hostel_id int NOT NULL REFERENCES hostels,
    joined date NOT NULL,
    left_on date,
    parent_email text,
    photo bytea, -- one small JPEG of the face
    face bytea   -- the 512 numbers that say whose face it is, 4 bytes each
  );
  -- Room-mates share a room, so only the same name in the same room counts as the same student.
  CREATE UNIQUE INDEX IF NOT EXISTS students_once ON students (hostel_id, lower(room), lower(name)) WHERE left_on IS NULL;
  -- One row per student per day. This is the attendance register.
  CREATE TABLE IF NOT EXISTS attendance (
    student_id int NOT NULL REFERENCES students,
    date date NOT NULL,
    at time NOT NULL,
    corrected boolean NOT NULL DEFAULT false,
    PRIMARY KEY (date, student_id)
  );
  -- Faces the real face check refused. detail holds the readings, never a picture.
  CREATE TABLE IF NOT EXISTS blocked (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    hostel_id int REFERENCES hostels ON DELETE SET NULL,
    student_id int REFERENCES students,
    at timestamptz NOT NULL,
    reason text NOT NULL,
    detail jsonb NOT NULL,
    tries int NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS staff (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE,
    name text NOT NULL,
    password text NOT NULL,
    admin boolean NOT NULL,
    hostel_id int REFERENCES hostels -- sees only this hostel; empty for all
  );
  CREATE TABLE IF NOT EXISTS sessions (hash text PRIMARY KEY, staff_id int NOT NULL REFERENCES staff ON DELETE CASCADE, until timestamptz NOT NULL);
  CREATE TABLE IF NOT EXISTS tries (key text PRIMARY KEY, n int NOT NULL, until timestamptz NOT NULL);
  -- Emails to parents, one per student and missed day.
  CREATE TABLE IF NOT EXISTS mails (
    student_id int NOT NULL REFERENCES students,
    date date NOT NULL,
    state text NOT NULL CHECK (state IN ('sending', 'sent', 'failed')),
    at timestamptz NOT NULL,
    sent_by text NOT NULL,
    problem text,
    PRIMARY KEY (date, student_id)
  );
  CREATE TABLE IF NOT EXISTS tablets (
    id text PRIMARY KEY,
    hash text NOT NULL, -- of the secret in its code
    hostel_id int NOT NULL REFERENCES hostels,
    made timestamptz NOT NULL,
    seen timestamptz, -- the last contact; empty until the code was used
    about jsonb NOT NULL DEFAULT '{}',
    removed boolean NOT NULL DEFAULT false
  );
  COMMIT;`;

export async function openStore(url, folder) {
  const db = await openPg(url, folder), { sql, one, tx } = db;
  await db.exec(SCHEMA);

  const raw = async (key) => (await one`SELECT value FROM settings WHERE key = ${key}`)?.value;
  const setRaw = (key, value) => sql`INSERT INTO settings VALUES (${key}, ${JSON.stringify(value)}::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  async function settings() {
    const saved = Object.fromEntries((await sql`SELECT key, value FROM settings`).map((r) => [r.key, r.value]));
    return Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, saved[k] ?? v]));
  }
  async function saveSettings(input) {
    const s = await settings(), text = (k, most) => String(input[k] ?? s[k]).trim().slice(0, most);
    const next = { company: text('company', 80), matching: input.matching ?? s.matching, real_check: input.real_check ?? s.real_check, mail_subject: tidy(text('mail_subject', 200)), mail_text: text('mail_text', 5000) };
    if (!next.company) throw new UserError('Enter a name for the top of the screen.');
    if (!next.mail_subject || !next.mail_text) throw new UserError('The email needs a subject and a text.');
    const odd = `${next.mail_subject} ${next.mail_text}`.match(/\{[^{}]*\}/g)?.find((w) => !['{name}', '{room}', '{hostel}', '{date}', '{company}'].includes(w));
    if (odd) throw new UserError(`${odd} is not known. Use {name}, {room}, {hostel}, {date} or {company}.`);
    if (!['strict', 'normal', 'relaxed'].includes(next.matching)) throw new UserError('Choose a face matching from the list.');
    if (!['normal', 'strict', 'off'].includes(next.real_check)) throw new UserError('Choose a real face check from the list.');
    await tx(async () => { for (const [k, v] of Object.entries(next)) await setRaw(k, v); });
    return next;
  }

  const hostels = () => sql`SELECT h.id, h.name, left(h.opens::text, 5) opens, left(h.closes::text, 5) closes, (SELECT count(*)::int FROM students WHERE hostel_id = h.id AND left_on IS NULL) students FROM hostels h ORDER BY h.id`;
  async function hostel(id) {
    const h = (await hostels()).find((x) => x.id === id);
    if (!h) throw new UserError('Choose a hostel.');
    return h;
  }
  async function saveHostel(id, input) {
    const name = tidy(input.name), opens = checkTime(input.opens), closes = checkTime(input.closes);
    if (!name || name.length > 60) throw new UserError('Enter a name of up to 60 characters.');
    if (opens >= closes) throw new UserError('Attendance has to end after it starts, on the same day.');
    if (await one`SELECT 1 FROM hostels WHERE lower(name) = lower(${name}) AND id <> ${id ?? 0}`) throw new UserError(`${name} exists already.`, 409);
    if (!id) return one`INSERT INTO hostels (name, opens, closes) VALUES (${name}, ${opens}, ${closes}) RETURNING id`;
    if (!(await one`UPDATE hostels SET name = ${name}, opens = ${opens}, closes = ${closes} WHERE id = ${checkId(id)} RETURNING id`)) throw new UserError('Hostel not found.', 404);
  }
  async function removeHostel(id) {
    if (await one`SELECT 1 FROM students WHERE hostel_id = ${checkId(id)} UNION ALL SELECT 1 FROM tablets WHERE hostel_id = ${id} UNION ALL SELECT 1 FROM staff WHERE hostel_id = ${id}`) throw new UserError('Students, staff or a tablet still belong to this hostel, or did in the past.', 409);
    await sql`DELETE FROM hostels WHERE id = ${id}`;
  }

  // Everything about students takes the hostel the person may see, or null for all.
  // face changes with every new photo, so that the pages do not show the one a browser has kept. Empty without a face.
  const students = (only = null) => sql`SELECT s.id, s.name, s.room, s.hostel_id, h.name hostel, s.joined, s.parent_email, left(md5(s.face), 8) face FROM students s JOIN hostels h ON h.id = s.hostel_id
    WHERE s.left_on IS NULL AND (${only}::int IS NULL OR s.hostel_id = ${only}) ORDER BY lower(s.name), s.id`;
  async function active(id) {
    const e = await one`SELECT id, name, room, hostel_id, joined, parent_email FROM students WHERE id = ${checkId(id)} AND left_on IS NULL`;
    if (!e) throw new UserError('Student not found.', 404);
    return e;
  }
  async function clean(input) {
    const e = { name: tidy(input.name), room: tidy(input.room), hostel_id: Number(input.hostel_id), joined: checkDate(input.joined || dateOf(new Date())), parent_email: addresses(input.parent_email) };
    if (!e.name || e.name.length > 80) throw new UserError('Enter a name of up to 80 characters.');
    if (!e.room || e.room.length > 20) throw new UserError('Enter a room number of up to 20 characters.');
    await hostel(e.hostel_id);
    return e;
  }
  const same = (e) => one`SELECT id FROM students WHERE hostel_id = ${e.hostel_id} AND lower(name) = lower(${e.name}) AND lower(room) = lower(${e.room}) AND left_on IS NULL`;
  const taken = (e) => new UserError(`${e.name} in room ${e.room} is already registered. If this is a different person, add an initial or surname.`, 409);

  async function addStudent(input) {
    const e = await clean(input);
    if (await same(e)) throw taken(e);
    // Removed and added again on the same day is still the same student, so that day keeps its one mark.
    const today = dateOf(new Date()), back = await one`UPDATE students SET left_on = NULL, parent_email = ${e.parent_email} WHERE id = (SELECT max(id) FROM students WHERE hostel_id = ${e.hostel_id} AND lower(name) = lower(${e.name}) AND lower(room) = lower(${e.room}) AND left_on = ${today}) RETURNING id`;
    return back ?? one`INSERT INTO students (name, room, hostel_id, joined, parent_email) VALUES (${e.name}, ${e.room}, ${e.hostel_id}, ${e.joined}, ${e.parent_email}) RETURNING id`;
  }
  async function updateStudent(id, input) {
    const e = await clean({ ...(await active(id)), ...input }), other = await same(e);
    if (other && other.id !== id) throw taken(e);
    await sql`UPDATE students SET name = ${e.name}, room = ${e.room}, hostel_id = ${e.hostel_id}, joined = ${e.joined}, parent_email = ${e.parent_email} WHERE id = ${id}`;
  }
  // Keeps the attendance history, erases the face, the photo and the parent's address.
  async function removeStudent(id) {
    await active(id);
    await sql`UPDATE students SET left_on = ${dateOf(new Date())}, face = NULL, photo = NULL, parent_email = NULL WHERE id = ${id}`;
  }
  // A whole list at once, without faces. Either every row is good or none is saved.
  async function importStudents(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 1000) throw new UserError('Paste between 1 and 1,000 students.');
    const all = await hostels(); let added = 0, known = 0;
    await tx(async () => {
      for (const [i, r] of rows.entries()) {
        const where = tidy(r?.hostel).toLowerCase(), h = where ? all.find((x) => x.name.toLowerCase() === where) : all.find((x) => x.id === Number(r?.hostel_id));
        try {
          if (!h) throw new UserError(where ? `there is no hostel called "${tidy(r.hostel)}"` : 'choose a hostel');
          await addStudent({ name: r.name, room: r.room, parent_email: r.parent_email, hostel_id: h.id }); added++;
        } catch (e) { if (e.status === 409) { known++; continue; } if (e instanceof UserError) throw new UserError(`Line ${i + 1}: ${e.message}`); throw e; }
      }
    });
    return { added, known };
  }

  const photo = async (id, only = null) => { const r = await one`SELECT photo FROM students WHERE id = ${checkId(id)} AND (${only}::int IS NULL OR hostel_id = ${only})`; return r?.photo ? Buffer.from(r.photo) : null; };
  function readPhoto(text) {
    const data = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/.exec(text ?? '')?.[1], jpeg = data && Buffer.from(data, 'base64');
    if (!jpeg || jpeg.length > 100_000 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new UserError('Take the photo again.');
    return jpeg;
  }
  function checkNumbers(d) {
    // The numbers always have length 1. Shorter ones, such as all zeros, would be fairly close to every face.
    if (!Array.isArray(d) || d.length !== FACE.size || !d.every(Number.isFinite) || Math.abs(Math.hypot(...d) - 1) > 0.01) throw new UserError('Face data is not valid. Reload this page.');
  }
  // Returns who else looks alike. Refused only when it is clearly the face of someone else.
  async function saveFace(id, { descriptors, photo: picture }) {
    await active(id);
    const jpeg = readPhoto(picture);
    if (!Array.isArray(descriptors) || descriptors.length < 1 || descriptors.length > 12) throw new UserError('Capture the face again.');
    descriptors.forEach(checkNumbers);
    if (descriptors.some((d) => distance(d, descriptors[0]) > FACE.one)) throw new UserError('The pictures do not look like one person. Try again with one face in view.');
    const face = unit(mean(descriptors)); // the average of several looks is steadier than any one of them
    const [near] = (await sql`SELECT name, room, face FROM students WHERE left_on IS NULL AND face IS NOT NULL AND id <> ${id}`).map((p) => ({ ...p, far: distance(face, toNumbers(p.face)) })).sort((a, b) => a.far - b.far);
    if (near?.far < FACE.same) throw new UserError(`This face is already registered to ${near.name} in room ${near.room}.`, 409);
    await sql`UPDATE students SET face = ${toBytes(face)}, photo = ${jpeg} WHERE id = ${id}`;
    return { alike: near?.far < FACE.alike ? `${near.name} (room ${near.room})` : null };
  }
  async function register(input) {
    if (input.agree !== true) throw new UserError('Confirm that the student agreed first.');
    return tx(async () => { const { id } = await addStudent(input); return { id, ...(await saveFace(id, input)) }; });
  }

  // What the tablet says: the first mark of the day counts, unless the admin corrected the day. It can arrive twice or late.
  async function mark(id, when) {
    if (!Number.isInteger(id)) return;
    await sql`INSERT INTO attendance (student_id, date, at) SELECT id, ${dateOf(when)}, ${timeOf(when)} FROM students WHERE id = ${id}
      ON CONFLICT (date, student_id) DO UPDATE SET at = excluded.at WHERE excluded.at < attendance.at AND NOT attendance.corrected`;
  }
  // The same thing again within ten minutes adds to the last row, so a poster in view does not fill the list.
  async function block(hostelId, id, reason, detail, when) {
    if (!['photo', 'screen', 'unsure'].includes(reason)) return;
    const who = Number.isInteger(id) ? (await one`SELECT id FROM students WHERE id = ${id}`)?.id ?? null : null, body = JSON.stringify(detail);
    const again = await one`UPDATE blocked SET at = ${when}, detail = ${body}::jsonb, tries = tries + 1 WHERE id = (SELECT max(id) FROM blocked WHERE hostel_id = ${hostelId}) AND student_id IS NOT DISTINCT FROM ${who}::int AND reason = ${reason} AND at BETWEEN ${when}::timestamptz - interval '10 minutes' AND ${when}::timestamptz RETURNING id`;
    if (!again) await sql`INSERT INTO blocked (hostel_id, student_id, at, reason, detail) VALUES (${hostelId}, ${who}, ${when}, ${reason}, ${body}::jsonb)`;
  }
  const blockedList = () => sql`SELECT b.at, b.reason, b.detail, b.tries, s.name, s.room, h.name hostel FROM blocked b LEFT JOIN students s ON s.id = b.student_id LEFT JOIN hostels h ON h.id = b.hostel_id ORDER BY b.id DESC LIMIT 200`;

  async function correct(id, date, time, now = new Date()) {
    checkDate(date);
    if (date > dateOf(now)) throw new UserError('That date has not happened yet.');
    if (!(await one`SELECT 1 FROM students WHERE id = ${checkId(id)}`)) throw new UserError('Student not found.', 404);
    if (!time) return void (await sql`DELETE FROM attendance WHERE student_id = ${id} AND date = ${date}`);
    await sql`INSERT INTO attendance VALUES (${id}, ${date}, ${checkTime(time)}, true) ON CONFLICT (date, student_id) DO UPDATE SET at = excluded.at, corrected = true`;
  }

  // What to show for a day without a mark. Someone added after that day's attendance is not absent.
  function blank(s, date, now) {
    const today = dateOf(now), time = timeOf(now);
    if (date > today || date < s.joined || (s.left_on && date >= s.left_on)) return '';
    if (date === today && time < s.opens) return 'Not open yet';
    if (date === today && time <= s.closes) return 'Not marked';
    return date === s.joined ? '' : 'Absent';
  }
  async function sheet(dates, only, now) {
    const from = dates[0], to = dates.at(-1);
    const marks = new Map((await sql`SELECT student_id, date, at, corrected FROM attendance WHERE date BETWEEN ${from} AND ${to}`).map((r) => [`${r.student_id}|${r.date}`, r]));
    return (await sql`SELECT s.id, s.name, s.room, s.hostel_id, s.joined, s.left_on, left(md5(s.face), 8) face, s.parent_email IS NOT NULL mailable, h.name hostel, h.opens::text opens, h.closes::text closes FROM students s JOIN hostels h ON h.id = s.hostel_id
      WHERE (${only}::int IS NULL OR s.hostel_id = ${only}) ORDER BY lower(s.name), s.id`)
      .map((s) => ({ ...s, days: dates.map((date) => { const r = marks.get(`${s.id}|${date}`); return { date, at: r?.at ?? null, corrected: r?.corrected ?? false, status: r ? 'Marked' : blank(s, date, now) }; }) }))
      .filter((s) => s.days.some((d) => d.status));
  }
  async function day(date, only = null, now = new Date()) {
    const mails = new Map((await sql`SELECT student_id, state, at, problem FROM mails WHERE date = ${checkDate(date)}`).map(({ student_id, ...m }) => [student_id, m]));
    return (await sheet([date], only, now)).map(({ days, joined, left_on, opens, closes, ...s }) => ({ ...s, ...days[0], mail: mails.get(s.id) ?? null }));
  }
  function month(ym, only = null, now = new Date()) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym ?? '')) throw new UserError('Enter a valid month.');
    const [y, m] = ym.split('-').map(Number), dates = Array.from({ length: new Date(Date.UTC(y, m, 0)).getUTCDate() }, (_, i) => `${ym}-${pad(i + 1)}`);
    return sheet(dates, only, now).then((people) => ({ dates, people: people.map(({ joined, left_on, opens, closes, ...s }) => s) }));
  }
  async function csv(ym, only, now) {
    // A leading =, +, - or @ would run as a formula in Excel.
    const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\r\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t; };
    const out = [['Date', 'Hostel', 'Room', 'Name', 'Marked at', 'Status', 'Corrected by admin']];
    for (const s of (await month(ym, only, now)).people) for (const d of s.days) if (d.status) out.push([d.date, s.hostel, s.room, s.name, d.at, d.status, d.corrected ? 'Yes' : '']);
    return `\ufeff${out.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
  }

  return { ...db, raw, setRaw, settings, saveSettings, hostels, hostel, saveHostel, removeHostel, students, addStudent, updateStudent, removeStudent, importStudents, photo, saveFace, register, mark, block, blockedList, correct, day, month, csv };
}
