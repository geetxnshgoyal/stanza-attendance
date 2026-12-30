// Emails to parents, sent when a teacher or warden asks for it. The mail account comes from the server's settings (SMTP_…).
import { createTransport } from 'nodemailer';
import { UserError, checkDate, dateOf } from './db.js';

export const MOST = 25; // per request, so that one never runs into the server's time limit. The page asks again for the rest.
const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const fill = (text, values) => text.replace(/\{(name|room|hostel|date|company)\}/g, (_, k) => values[k]);

export function openMail(store, env, more = {}) {
  const { sql } = store, { SMTP_HOST: host, SMTP_PORT, SMTP_USER: user, SMTP_PASS: pass } = env, port = Number(SMTP_PORT || 465), from = env.MAIL_FROM || user;
  const here = ['localhost', '127.0.0.1'].includes(host), ready = Boolean(host && from);
  // The password never travels unencrypted.
  const connect = () => {
    if (!ready) throw new UserError('Email is not connected yet. Add SMTP_HOST, SMTP_USER and SMTP_PASS to the server\'s settings.', 503);
    return createTransport({ pool: true, maxConnections: 1, host, port, secure: port === 465, requireTLS: port !== 465 && !here, ignoreTLS: here, auth: pass ? { user, pass } : undefined, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, ...more });
  };
  const letter = (s, e, date) => { const v = { name: e.name, room: e.room, hostel: e.hostel, date: longDate(date), company: s.company }; return { subject: fill(s.mail_subject, v), text: fill(s.mail_text, v) }; };
  const post = (line, s, to, mail) => line.sendMail({ from: { name: s.company, address: from }, to, headers: { 'Auto-Submitted': 'auto-generated' }, ...mail });
  const explain = (e) => ['EAUTH'].includes(e.code) || [530, 534, 535].includes(e.responseCode) ? 'The mail account refused its password.' : e.responseCode ? `The mail server answered: ${String(e.response).replace(/\s+/g, ' ').slice(0, 160)}` : `The mail server cannot be reached (${e.code ?? e.message}).`;

  // Writes to the parents of these students, if they really are absent. Nobody gets the same email twice.
  async function send({ date, ids }, me, now = new Date()) {
    if (!Array.isArray(ids) || !ids.length || ids.length > MOST) throw new UserError(`Choose between 1 and ${MOST} students.`);
    if (checkDate(date) > dateOf(now)) throw new UserError('That date has not happened yet.');
    const s = await store.settings(), absent = (await store.day(date, me.hostel_id, now)).filter((e) => ids.includes(e.id) && e.status === 'Absent' && e.mailable);
    const line = connect(), result = { sent: 0, failed: 0, problem: null };
    try {
      for (const e of absent) {
        // Taking the row first keeps two people who press the button together from both writing. After ten minutes a row that never finished may be tried again.
        const [mine] = await sql`INSERT INTO mails VALUES (${e.id}, ${date}, 'sending', now(), ${me.name}, NULL) ON CONFLICT (date, student_id) DO UPDATE SET state = 'sending', at = now(), sent_by = excluded.sent_by, problem = NULL
          WHERE mails.state = 'failed' OR (mails.state = 'sending' AND mails.at < now() - interval '10 minutes') RETURNING student_id`;
        if (!mine) continue;
        const [{ parent_email: to }] = await sql`SELECT parent_email FROM students WHERE id = ${e.id}`;
        try {
          await post(line, s, to, letter(s, e, date));
          await sql`UPDATE mails SET state = 'sent', at = now() WHERE student_id = ${e.id} AND date = ${date}`; result.sent++;
        } catch (err) {
          const only = err.code === 'EENVELOPE' && err.responseCode >= 500, problem = only ? 'The address was refused.' : explain(err);
          await sql`UPDATE mails SET state = 'failed', problem = ${problem} WHERE student_id = ${e.id} AND date = ${date}`; result.failed++;
          if (!only) { result.problem = problem; break; } // it would happen to all the others too
        }
      }
    } finally { line.close(); }
    return result;
  }
  // What parents get, with a made-up student, to the person who asks.
  async function test(me) {
    const s = await store.settings(), line = connect(), mail = letter(s, { name: 'Asha Rao', room: '101', hostel: 'Hostel 1' }, dateOf(new Date()));
    try { await post(line, s, me.email, { ...mail, subject: `Example: ${mail.subject}` }); } catch (e) { throw new UserError(explain(e), 502); } finally { line.close(); }
    return { to: me.email };
  }
  return { ready, from: from ?? null, send, test };
}
