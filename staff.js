// Who may use the website. An admin does everything; the others see attendance and email parents, for one hostel or for all.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { UserError, addresses } from './db.js';

const stretch = promisify(scrypt), HOURS = 12, PHONE_HOURS = 30 * 24; // an installed app is on someone's own phone, a browser may be shared
export const digest = (text) => createHash('sha256').update(text).digest('hex');
export const alike = (a, b) => timingSafeEqual(Buffer.from(digest(String(a))), Buffer.from(digest(String(b))));
async function lock(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new UserError('Choose a password of at least 10 characters.');
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await stretch(password, salt, 32)).toString('hex')}`;
}
async function fits(password, saved) {
  const [salt, want] = (saved || `${'0'.repeat(32)}:${'0'.repeat(64)}`).split(':'); // an unknown address takes as long as a known one
  return timingSafeEqual(await stretch(String(password ?? '').slice(0, 200), salt, 32), Buffer.from(want, 'hex')) && Boolean(saved);
}

export function openStaff(store) {
  const { sql, one, tx } = store;
  const shape = ({ id, name, email, admin, hostel_id }) => ({ id, name, email, admin, hostel_id });
  const needsSetup = async () => !(await one`SELECT 1 FROM staff LIMIT 1`);

  // Wrong tries make the next one wait: a minute after the limit, then twice as long each time, up to an hour.
  async function guarded(keys, work) {
    for (const [key] of keys) {
      const t = await one`SELECT ceil(extract(epoch FROM until - now()) / 60)::int wait FROM tries WHERE key = ${key} AND until > now()`;
      if (t) throw new UserError(`Too many wrong tries. Try again in ${t.wait} min.`, 429);
    }
    const r = await work();
    if (r) { await sql`DELETE FROM tries WHERE key = ${keys[0][0]}`; return r; }
    for (const [key, most] of keys) await sql`INSERT INTO tries VALUES (${key}, 1, now()) ON CONFLICT (key) DO UPDATE SET n = CASE WHEN tries.until < now() - interval '1 day' THEN 1 ELSE tries.n + 1 END,
      until = now() + CASE WHEN tries.n + 1 < ${most}::int THEN interval '0' ELSE least(60, power(2, least(10, tries.n + 1 - ${most}::int))) * interval '1 minute' END`;
    return null;
  }

  async function start(id, stay = false) {
    const hours = stay === true ? PHONE_HOURS : HOURS;
    const token = randomBytes(32).toString('base64url');
    await sql`DELETE FROM sessions WHERE until < now()`;
    await sql`INSERT INTO sessions VALUES (${digest(token)}, ${id}, now() + ${hours}::int * interval '1 hour')`;
    return { token, seconds: hours * 3600 };
  }
  const who = async (token) => token ? (await one`SELECT s.id, s.name, s.email, s.admin, s.hostel_id FROM sessions x JOIN staff s ON s.id = x.staff_id WHERE x.hash = ${digest(token)} AND x.until > now()`) ?? null : null;
  const end = (token) => sql`DELETE FROM sessions WHERE hash = ${digest(token ?? '')}`;

  // Someone whose address Google has confirmed.
  async function known(email, stay) {
    const s = await one`SELECT id FROM staff WHERE email = ${email}`;
    if (!s) throw new UserError(`${email} has no login here. Ask your admin to add it.`, 403);
    return start(s.id, stay);
  }
  async function login({ email, password, stay }, from) {
    const address = String(email ?? '').trim().toLowerCase().slice(0, 200);
    const s = await guarded([[`in:${from}:${address}`, 5], [`in:${address}`, 50]], async () => {
      const s = await one`SELECT id, password FROM staff WHERE email = ${address}`;
      return (await fits(password, s?.password)) ? s : null;
    });
    if (!s) throw new UserError('Wrong email or password.', 401);
    return start(s.id, stay);
  }
  // The first admin. On the internet anybody could be first, so it takes the code from the server's settings.
  async function setup(input, code, from) {
    if (!(await needsSetup())) throw new UserError('Setup is already done.', 409);
    if (!code) throw new UserError('Set SETUP_CODE on the server first.', 403);
    if (!(await guarded([[`setup:${from}`, 5], ['setup', 50]], async () => alike(input.code ?? '', code)))) throw new UserError('Wrong setup code.', 401);
    const s = await clean({ ...input, admin: true }), password = await lock(input.password);
    const { id } = await tx(async () => {
      await sql`LOCK TABLE staff`;
      if (!(await needsSetup())) throw new UserError('Setup is already done.', 409);
      if (!(await store.hostels()).length) for (const n of [1, 2, 3]) await sql`INSERT INTO hostels (name) VALUES (${`Hostel ${n}`})`;
      return one`INSERT INTO staff (email, name, password, admin) VALUES (${s.email}, ${s.name}, ${password}, true) RETURNING id`;
    });
    return start(id);
  }

  async function clean(input) {
    const email = addresses(input.email)?.toLowerCase(), name = String(input.name ?? '').trim().slice(0, 80), admin = input.admin === true, hostel_id = admin || !input.hostel_id ? null : Number(input.hostel_id);
    if (!email || email.includes(',')) throw new UserError('Enter one email address.');
    if (!name) throw new UserError('Enter a name.');
    if (hostel_id !== null) await store.hostel(hostel_id);
    return { email, name, admin, hostel_id };
  }
  const list = async () => (await sql`SELECT * FROM staff ORDER BY lower(name)`).map(shape);
  async function add(input) {
    const s = await clean(input), password = input.password ? await lock(input.password) : ''; // without one they can only come with Google
    const r = await one`INSERT INTO staff (email, name, password, admin, hostel_id) VALUES (${s.email}, ${s.name}, ${password}, ${s.admin}, ${s.hostel_id}) ON CONFLICT (email) DO NOTHING RETURNING id`;
    if (!r) throw new UserError(`${s.email} has a login already.`, 409);
    return r;
  }
  async function remove(id, me) {
    if (id === me.id) throw new UserError('You cannot remove yourself.');
    await sql`DELETE FROM staff WHERE id = ${id}`; // and their sessions
  }
  // An admin gives someone a new password. Whoever used the old one is signed out.
  async function reset(id, password) {
    if (!(await one`UPDATE staff SET password = ${await lock(password)} WHERE id = ${id} RETURNING id`)) throw new UserError('Login not found.', 404);
    await sql`DELETE FROM sessions WHERE staff_id = ${id}`;
  }
  async function change(me, { old, password, stay }) {
    const ok = await guarded([[`change:${me.id}`, 5]], async () => fits(old, (await one`SELECT password FROM staff WHERE id = ${me.id}`)?.password));
    if (!ok) throw new UserError('The current password is wrong.', 403);
    await reset(me.id, password);
    return start(me.id, stay);
  }
  return { needsSetup, who, known, login, setup, end, list, add, remove, reset, change };
}
