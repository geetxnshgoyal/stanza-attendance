import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { openStore, addresses } from '../db.js';
import { openMail } from '../mail.js';

// A pretend mail server on this computer. It keeps what it gets and refuses what it is told to.
async function post({ password = 'secret', refuse = [] } = {}) {
  const mails = [], seen = [], state = { password, refuse };
  const server = net.createServer((s) => {
    let mail = null, text = '', data = false; const say = (l) => s.write(`${l}\r\n`);
    s.on('error', () => {}); say('220 pretend');
    s.on('data', (part) => {
      text += part;
      for (let end; (end = text.indexOf(data ? '\r\n.\r\n' : '\r\n')) >= 0;) {
        const line = text.slice(0, end); text = text.slice(end + (data ? 5 : 2));
        if (data) { data = false; mails.push({ ...mail, text: line.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) }); say('250 ok'); continue; }
        seen.push(line);
        if (/^EHLO/i.test(line)) say('250-pretend\r\n250 AUTH PLAIN');
        else if (/^AUTH PLAIN/i.test(line)) say(Buffer.from(line.slice(11), 'base64').toString().split('\0')[2] === state.password ? '235 ok' : '535 5.7.8 not accepted');
        else if (/^MAIL FROM/i.test(line)) { mail = { from: /<(.*)>/.exec(line)[1], to: [] }; say('250 ok'); }
        else if (/^RCPT TO/i.test(line)) { const to = /<(.*)>/.exec(line)[1]; if (state.refuse.includes(to)) say('550 5.1.1 no such user'); else { mail.to.push(to); say('250 ok'); } }
        else if (/^DATA/i.test(line)) { data = true; say('354 go'); } else if (/^QUIT/i.test(line)) { say('221 bye'); s.end(); } else say(/^STARTTLS/i.test(line) ? '502 no encryption here' : '250 ok');
      }
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { mails, seen, state, port: server.address().port, close: () => server.close(), to: () => mails.flatMap((m) => m.to).sort() };
}

// Six students, a mail server and a clock that the test turns. The day before is a Wednesday.
async function setUp(options = {}) {
  const s = openStore(':memory:'), p = await post(options), t = { at: new Date('2026-12-30T14:00:00'), tablets: [] }, id = {};
  for (const [i, name] of ['Asha Rao', 'Bala', 'Chitra', 'Dev', 'Esha', 'Farid'].entries()) id[name] = s.addEmployee({ name, room: `${101 + i}`, joined: '2026-12-01', parent_email: name === 'Farid' ? '' : `${name.split(' ')[0].toLowerCase()}@home.test` }).id;
  s.saveSettings({ company: 'Stanza' });
  const m = openMail(s, { state: () => ({ tablets: t.tablets }) }, { now: () => t.at, every: 0 });
  const on = (more) => m.save({ on: true, from: 'desk@stanza.test', password: 'secret', host: 'localhost', port: p.port, ...more });
  return { s, p, t, id, m, on, go: async (at) => { t.at = new Date(at); await m.check(); }, end() { p.close(); s.close(); } };
}
const rows = (s, date, now) => Object.fromEntries(s.day(date, new Date(now)).map((r) => [r.name, r.mail?.sent_at ? 'sent' : r.mail?.problem ?? null]));

test('after midnight the parents of everyone without a mark get one email', async () => {
  const { s, p, id, m, on, go, end } = await setUp(); await on();
  s.correct(id.Bala, '2026-12-30', '09:10', new Date('2026-12-30T14:00:00')); s.correct(id.Dev, '2026-12-30', '23:59', new Date('2026-12-30T23:59:30'));
  s.addEmployee({ name: 'New Today', room: '1', joined: '2026-12-30', parent_email: 'new@home.test' });
  await go('2026-12-30T23:59:59'); assert.equal(p.mails.length, 0);
  await go('2026-12-31T00:00:10'); assert.deepEqual(p.to(), ['asha@home.test', 'chitra@home.test', 'esha@home.test']);
  const mail = p.mails.find((x) => x.to[0] === 'asha@home.test');
  assert.equal(mail.from, 'desk@stanza.test');
  assert.match(mail.text, /^From: Stanza <desk@stanza\.test>/m); assert.match(mail.text, /^Subject: No attendance for Asha Rao on 30 December 2026/m); assert.match(mail.text, /^Auto-Submitted: auto-generated/mi);
  assert.match(mail.text, /Asha Rao \(Room 101\) did not mark attendance at Stanza on Wednesday,\s30 December 2026/);
  for (const at of ['2026-12-31T00:00:30', '2026-12-31T09:00:00']) await go(at);
  assert.equal(p.mails.length, 3); // never twice
  assert.deepEqual(rows(s, '2026-12-30', '2026-12-31T09:00:00'), { 'Asha Rao': 'sent', Bala: null, Chitra: 'sent', Dev: null, Esha: 'sent', Farid: 'none', 'New Today': null });
  assert.deepEqual({ ...m.state().last }, { date: '2026-12-30', sent: 3, none: 1, refused: 0 }); assert.deepEqual(m.state().missing, ['Farid']);
  s.updateEmployee(id.Farid, { parent_email: 'farid@home.test' }); await go('2026-12-31T10:00:00'); assert.equal(p.mails.length, 3); // an address added later is for the days to come
  s.correct(id.Bala, '2026-12-31', '09:00', new Date('2026-12-31T12:00:00')); await go('2027-01-01T00:00:10');
  assert.equal(p.mails.length, 9); assert.ok(p.to().includes('farid@home.test')); assert.ok(p.to().includes('new@home.test')); end();
});

test('off days, removed students and days before it was switched on bring no email', async () => {
  const { s, p, id, m, on, go, end } = await setUp(); s.correct(id.Bala, '2026-12-29', '09:00', new Date('2026-12-30T14:00:00'));
  await on(); await go('2026-12-30T15:00:00'); assert.equal(p.mails.length, 0); // Tuesday was before that
  s.saveSettings({ weekly_off: [3] }); await go('2026-12-31T00:01:00'); assert.equal(p.mails.length, 0); // a Wednesday
  s.saveSettings({ weekly_off: [0] }); s.correct(id.Bala, '2026-12-30', '09:00', new Date('2026-12-31T00:01:00')); s.removeEmployee(id.Chitra, new Date('2026-12-31T00:01:00'));
  assert.equal(s.db.prepare('SELECT parent_email FROM employees WHERE id = ?').get(id.Chitra).parent_email, null);
  await go('2026-12-31T00:01:30'); assert.deepEqual(p.to(), ['asha@home.test', 'dev@home.test', 'esha@home.test']);
  await m.save({ on: false }); await go('2027-01-02T00:01:00'); assert.equal(p.mails.length, 3);
  await on(); await go('2027-01-02T08:00:00'); assert.equal(p.mails.length, 3); end(); // nor the days while it was off
});

test('when nobody at all was marked it asks first', async () => {
  const { p, m, on, go, end } = await setUp(); await on();
  await go('2026-12-31T00:01:00'); assert.equal(p.mails.length, 0); assert.match(m.state().waiting[0].text, /Nobody at all was marked on Wednesday, 30 December 2026/); assert.equal(m.state().waiting[0].students, 6);
  await go('2026-12-31T00:11:00'); await go('2026-12-31T01:11:00'); assert.deepEqual(p.to(), ['desk@stanza.test']); assert.match(p.mails[0].text, /waiting for you/); // told once
  m.decide({ date: '2026-12-30', send: true }); await m.check(); assert.equal(p.mails.length, 6);
  await go('2027-01-01T00:01:00'); m.decide({ date: '2026-12-31', send: false }); await go('2027-01-01T03:00:00'); assert.equal(p.mails.length, 6); assert.deepEqual(m.state().waiting, []);
  assert.throws(() => m.decide({ date: '2026-12-31', send: true }), /not waiting/); end();
});

test('with a handful of students nobody is not odd, so it does not ask', async () => {
  const { s, p, id, on, go, end } = await setUp(); for (const n of ['Chitra', 'Dev', 'Esha', 'Farid']) s.removeEmployee(id[n], new Date('2026-12-30T14:00:00'));
  await on(); await go('2026-12-31T00:00:20'); assert.deepEqual(p.to(), ['asha@home.test', 'bala@home.test']); end();
});

test('a tablet that may still have marks is waited for', async () => {
  const { s, p, t, id, m, on, go, end } = await setUp(); await on(); s.correct(id.Bala, '2026-12-30', '09:10', new Date('2026-12-30T14:00:00'));
  t.tablets = [{ name: 'Samsung Tab', seen: new Date('2026-12-30T21:30:00').getTime(), removed: false }];
  await go('2026-12-31T00:01:00'); assert.equal(p.mails.length, 0); assert.match(m.state().waiting[0].text, /Samsung Tab has been out of contact since Wednesday, 30 December 2026, 21:30/);
  s.mark(id['Asha Rao'], new Date('2026-12-30T22:00:00'), 0.5); t.tablets[0].seen = new Date('2026-12-31T00:01:20').getTime(); t.tablets[0].more = true;
  await go('2026-12-31T00:01:30'); assert.equal(p.mails.length, 0); // it is in the middle of telling
  assert.match(m.state().waiting[0].text, /remove it under Tablet/);
  t.tablets[0].more = false; await go('2026-12-31T00:01:50'); assert.deepEqual(p.to(), ['chitra@home.test', 'dev@home.test', 'esha@home.test']); end();
});

test('nothing waits when nobody could get an email anyway', async () => {
  const { s, p, t, id, m, on, go, end } = await setUp(); await on(); for (const n of Object.values(id)) s.updateEmployee(n, { parent_email: '' });
  t.tablets = [{ name: 'Samsung Tab', seen: new Date('2026-12-30T21:30:00').getTime(), removed: false }];
  await go('2026-12-31T00:20:00'); assert.deepEqual(m.state().waiting, []); assert.equal(p.mails.length, 0); assert.equal(m.state().last.none, 6); end();
});

test('a refused address does not stop the others, and a new one gets its email', async () => {
  const { s, p, id, on, go, end } = await setUp({ refuse: ['chitra@home.test'] }); await on(); s.correct(id.Bala, '2026-12-30', '09:10', new Date('2026-12-30T14:00:00'));
  await go('2026-12-31T00:00:20'); await go('2026-12-31T01:00:20'); assert.deepEqual(p.to(), ['asha@home.test', 'dev@home.test', 'esha@home.test']);
  assert.match(rows(s, '2026-12-30', '2026-12-31T02:00:00').Chitra, /Address refused: 550/);
  s.updateEmployee(id.Chitra, { parent_email: 'chitra.new@home.test, father@home.test' }); await go('2026-12-31T08:00:00');
  assert.deepEqual(p.mails.at(-1).to, ['chitra.new@home.test', 'father@home.test']); assert.equal(p.mails.length, 4); end();
});

test('without internet or with a wrong password it says so and tries again later', async () => {
  const { s, p, t, id, m, on, go, end } = await setUp();
  await assert.rejects(on({ password: 'wrong' }), /does not accept/); assert.equal(m.state().on, false); assert.equal(m.state().saved, false); assert.equal(s.raw('mail_password'), undefined);
  await assert.rejects(on({ port: 1 }), /cannot be reached on port 1/);
  await on(); s.correct(id.Bala, '2026-12-30', '09:10', new Date('2026-12-30T14:00:00')); p.state.password = 'changed';
  await go('2026-12-31T00:00:20'); assert.match(m.state().problem, /does not accept/); const tries = p.seen.length;
  await go('2026-12-31T00:30:00'); assert.equal(p.seen.length, tries); // not again and again, or the provider locks the account
  p.state.password = 'secret'; await go('2026-12-31T01:01:00'); assert.equal(p.mails.length, 4); assert.equal(m.state().problem, null);
  await go('2027-01-20T08:00:00'); // switched off for weeks: only the last seven days, and nobody was marked on them
  assert.equal(m.state().waiting.length, 6); assert.equal(m.state().waiting[0].date, '2027-01-13'); end();
});

test('the password stays on this computer and never travels unencrypted', async () => {
  const { p, m, on, end } = await setUp(); await on(); assert.ok(!JSON.stringify(m.state()).includes('secret')); const before = p.seen.length;
  await assert.rejects(on({ host: 'localhost.', from: 'other@stanza.test' }), /no encryption here/); assert.ok(!p.seen.slice(before).some((l) => /^AUTH/i.test(l)));
  await assert.rejects(on({ from: 'someone@outlook.com' }), /Outlook/); await assert.rejects(on({ from: 'desk@company.test', host: '' }), /Mail server/); await assert.rejects(on({ from: 'new@stanza.test', password: '', host: 'mail.example.com' }), /app password/);
  assert.deepEqual(await m.test(), { to: 'desk@stanza.test' }); assert.match(p.mails[0].text, /Subject: Example: No attendance for Asha Rao/); end();
});

test('addresses are checked', () => {
  assert.equal(addresses(' a.b+c@home.co.in ;  d@x.org '), 'a.b+c@home.co.in, d@x.org'); assert.equal(addresses('  '), null); assert.equal(addresses(null), null);
  for (const bad of ['a', 'a@b', 'a@b.', '@b.com', 'a@b@c.com', 'a b@c.com d', '<a@b.com>', 'a@b.com\r\nBcc: x@y.com', 'a@b.co,b@b.co,c@b.co,d@b.co']) assert.throws(() => addresses(bad), /email address/, bad);
});
