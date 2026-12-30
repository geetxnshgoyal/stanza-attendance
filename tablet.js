// The scanning tablets. Each belongs to one hostel, knows only its students, and only tells who was marked.
// The other end is tablet/…/Link.kt. HTTPS keeps the talk private; the secret in the code shows that it is our tablet.
import { createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import './real.js';
import { UserError, ZONE, dateOf } from './db.js';
import { alike, digest } from './staff.js';

const ROUNDS = 200_000;
export function openTablets(store) {
  const { sql, one } = store;

  // shortcut: all faces go in one answer, about 3 KB each. Vercel answers hold 4.5 MB, so split it above 1,400 students per hostel.
  async function students(hostel) {
    const rows = (await sql`SELECT id, name, room, face FROM students WHERE left_on IS NULL AND hostel_id = ${hostel} ORDER BY id`).map((s) => ({ ...s, face: s.face ? Buffer.from(s.face).toString('base64') : '' }));
    return { rows, version: createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16) };
  }

  async function answer(bearer, { told = [], list: has, about = {} }) {
    const [id, secret] = String(bearer ?? '').split('.'), t = /^[0-9a-f]{16}$/.test(id) && await one`SELECT * FROM tablets WHERE id = ${id}`;
    if (!t || !alike(digest(secret ?? ''), t.hash)) throw new UserError('This tablet is not connected.', 401);
    if (!t.seen && Date.now() - t.made > 15 * 60_000) { await sql`DELETE FROM tablets WHERE id = ${id}`; throw new UserError('This code is too old.', 401); }
    if (!Array.isArray(told) || told.length > 100 || !about || typeof about !== 'object') throw new UserError('Not understood.');
    for (const m of told) try {
      const at = new Date(Math.min(Date.now(), Number(m.at)));
      if (!(Date.now() - at < 30 * 864e5)) continue; // a broken clock
      if (m.refused) await store.block(t.hostel_id, m.student, m.refused, Real.decide(m.readings).detail, at); else await store.mark(m.student, at);
    } catch (e) { console.error('Tablet:', e); if (!(e instanceof UserError) && !/^2[23]/.test(e.code)) throw e; } // the tablet keeps its marks and sends them again, unless this very message can never be saved
    if (t.removed || (about.gone && told.length < 100)) { await sql`DELETE FROM tablets WHERE id = ${id}`; return { removed: true }; }
    const short = (v, n) => String(v ?? '').slice(0, n), said = { name: short(about.name, 80), version: short(about.version, 20), locked: about.locked === true, pin: about.pin === true, power: about.power === true, battery: Number(about.battery) || 0, waiting: (Number(about.waiting) || 0) > told.length };
    await sql`UPDATE tablets SET seen = now(), about = ${JSON.stringify(said)}::jsonb WHERE id = ${id}`;
    const now = new Date(), s = await store.settings(), h = await store.hostel(t.hostel_id), { rows, version } = await students(h.id);
    const marked = await sql`SELECT a.student_id id, a.at FROM attendance a JOIN students s ON s.id = a.student_id WHERE a.date = ${dateOf(now)} AND s.hostel_id = ${h.id}`;
    return {
      now: now.getTime(), day: dateOf(now), zone: ZONE, company: s.company, hostel: h.name, opens: h.opens, closes: h.closes, level: s.real_check, matching: s.matching, password: await store.raw('tablet_password') ?? null,
      list: version, ...(has === version ? {} : { students: rows }), marked: marked.map((r) => r.id), times: marked.map((r) => r.at),
    };
  }

  // The code that lets staff out of the app. The tablet gets only its fingerprint.
  async function savePassword(password) {
    if (!/^\d{6,12}$/.test(password ?? '')) throw new UserError('Choose a bypass code of 6 to 12 digits.');
    const salt = randomBytes(16);
    await store.setRaw('tablet_password', `${ROUNDS}:${salt.toString('base64')}:${pbkdf2Sync(password, salt, ROUNDS, 32, 'sha256').toString('base64')}`);
  }
  // The code a new tablet reads. Whoever has it can connect, so it works for 15 minutes and for one tablet.
  async function add(hostelId, origin) {
    if (!(await store.raw('tablet_password'))) throw new UserError('Choose a bypass code first.');
    await store.hostel(hostelId);
    await sql`DELETE FROM tablets WHERE seen IS NULL AND made < now() - interval '15 minutes'`;
    const id = randomBytes(8).toString('hex'), secret = randomBytes(24).toString('base64url');
    await sql`INSERT INTO tablets (id, hash, hostel_id, made) VALUES (${id}, ${digest(secret)}, ${hostelId}, now())`;
    return { id, code: `stanza2 ${origin} ${id}.${secret}` };
  }
  // The tablet forgets the students at its next contact, and only then is it really gone.
  async function remove(id) {
    const t = await one`UPDATE tablets SET removed = true WHERE id = ${id} RETURNING seen`;
    if (!t) throw new UserError('Tablet not found.', 404);
    if (!t.seen) await sql`DELETE FROM tablets WHERE id = ${id}`;
  }
  const list = () => sql`SELECT t.id, t.seen, t.removed, t.about, t.hostel_id, h.name hostel FROM tablets t JOIN hostels h ON h.id = t.hostel_id WHERE t.seen IS NOT NULL ORDER BY t.hostel_id, t.made`;
  const state = async () => ({ password: Boolean(await store.raw('tablet_password')), tablets: await list() });

  // Tablets that may still hold marks of this day, because they have not been in contact since it closed. A wrong email worries a family for nothing.
  const silent = (date, only) => sql`SELECT h.name hostel, t.seen FROM tablets t JOIN hostels h ON h.id = t.hostel_id WHERE t.seen IS NOT NULL AND NOT t.removed AND (${only}::int IS NULL OR h.id = ${only})
    AND now() > (${date}::date + h.closes) AT TIME ZONE ${ZONE} AND (t.seen < (${date}::date + h.closes) AT TIME ZONE ${ZONE} OR (t.about->>'waiting')::boolean)`;
  return { answer, savePassword, add, remove, state, silent };
}
