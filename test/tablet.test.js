import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../real.js';
import '../public/qr.js';
import { setUp } from '../cable.js';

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
function pretend(says) {
  const folder = mkdtempSync(join(tmpdir(), 'stanza-')), tool = join(folder, 'adb'), apk = join(folder, 'app.apk'); writeFileSync(apk, 'x');
  const usual = { devices: 'List of devices attached\nR52N\tdevice\n', 'shell for p': 'samsung\nSM-X200\n33\n13\narm64-v8a,armeabi-v7a\n', install: 'Performing Streamed Install\nSuccess\n', 'shell dumpsys': 'Current Device Policy Manager state:\n', 'shell dpm': 'Success: Device owner set to package attendance.stanza.tablet\n', 'shell am start': 'Starting: Intent { cmp=attendance.stanza.tablet/.MainActivity (has extras) }\n', 'shell input': '' };
  writeFileSync(tool, `#!/bin/sh\necho "$*" >> '${folder}/log'\n[ "$1" = -s ] && shift 2\ncase "$*" in\n${Object.entries({ ...says, ...usual, ...says }).map(([k, v]) => `"${k}"*) cat <<'END'\n${v.replace(/\n$/, '')}\nEND\n;;`).join('\n')}\nesac\n`); chmodSync(tool, 0o755);
  const said = [];
  return { log: () => readFileSync(join(folder, 'log'), 'utf8'), said, run: () => setUp({ root: folder, apk, tool: () => tool, patience: 1, say: (t) => said.push(t) }) };
}
const unix = { skip: process.platform === 'win32' && 'needs a shell' };

test('the cable setup installs, locks and opens the app', unix, async () => {
  const p = pretend({}); assert.equal(await p.run(), null); assert.equal(p.said[0], 'Found Samsung SM-X200');
  assert.match(p.log(), /-s R52N install -r -g .*app\.apk\n[^]*dpm set-device-owner attendance\.stanza\.tablet\/\.Owner\n[^]*am start -a android\.intent\.action\.MAIN -c android\.intent\.category\.HOME -p attendance\.stanza\.tablet/);
});

test('the cable setup says what is in the way', unix, async () => {
  const fails = (says, why) => assert.rejects(pretend(says).run(), why);
  await fails({ devices: 'List of devices attached\n' }, /No tablet found/);
  await fails({ devices: 'List of devices attached\nA\tdevice\nB\tdevice\n' }, /More than one/);
  await fails({ devices: 'List of devices attached\nA\tunauthorized\n' }, /tap Allow/);
  await fails({ 'shell for p': 'acer\nOld\n24\n7.0\narm64-v8a\n' }, /Android 7\.0/);
  await fails({ 'shell for p': 'acer\nChrome\n33\n13\nx86_64\n' }, /Intel/);
  await fails({ install: 'Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n' }, /full/);
  await fails({ install: 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]\n' }, /different key/);
  await fails({ install: 'Failure [SOMETHING_NEW]\n' }, /SOMETHING_NEW/);
});

test('a tablet with an account works but is reported as not locked, and one locked before is fine', unix, async () => {
  const some = 'java.lang.IllegalStateException: Not allowed to set the device owner because there are already some accounts on the device\n';
  const accounts = pretend({ 'shell dpm': some, 'shell dumpsys account': '  Accounts: 1\n' }); assert.match(await accounts.run(), /account/); assert.match(accounts.log(), /am start -n/);
  const starting = pretend({ 'shell dpm': some, 'shell dumpsys account': '  Accounts: 0\n' }); await starting.run(); assert.equal(starting.log().match(/set-device-owner/g).length, 2); // it says so too while it is still starting
  const before = pretend({ 'shell dumpsys': 'Device Owner: \n    admin=ComponentInfo{attendance.stanza.tablet/attendance.stanza.tablet.Owner}\n' }); assert.equal(await before.run(), null); assert.ok(!before.log().includes('set-device-owner'));
  assert.match(await pretend({ 'shell dpm': 'Trying to set the device owner (a/b), but device owner (com.other/.X) is already set.\n' }).run(), /already manages/);
});
