// Sets a tablet up over a USB cable: installs the app, gives it Android's rights over the tablet, so that nobody can
// close or remove it without the password, and connects it to this computer. The page asks for state() while it works.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { UserError } from './db.js';

const APP = 'attendance.stanza.tablet', TOOL = process.platform === 'win32' ? 'adb.exe' : 'adb';
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Android's own tool for the cable, wherever it was installed.
function findTool(root) {
  const { ADB, ANDROID_HOME, LOCALAPPDATA, PATH = '' } = process.env;
  const kits = [ANDROID_HOME, join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk'), LOCALAPPDATA && join(LOCALAPPDATA, 'Android/Sdk'), root];
  return [ADB, ...kits.filter(Boolean).map((d) => join(d, 'platform-tools', TOOL)), ...PATH.split(delimiter).map((d) => join(d, TOOL))].find((f) => f && existsSync(f));
}

const INSTALL = [
  [/INSUFFICIENT_STORAGE/, 'The tablet is full. The app needs about 500 MB. Remove something, then try again.'],
  [/UPDATE_INCOMPATIBLE|signatures do not match/, 'Another version of the app is on the tablet, signed with a different key. Remove it there first, then try again.'],
  [/VERSION_DOWNGRADE/, 'The tablet already has a newer version of the app.'],
  [/USER_RESTRICTED|INSTALL_FAILED_ABORTED/, 'The tablet did not allow the installation. If it asks, tap Install. On Xiaomi, first turn on "Install via USB" in the developer options.'],
  [/VERIFICATION_FAILURE|blocked/i, 'Google Play Protect stopped the installation. On the tablet choose "More details", then "Install anyway", and try again.'],
];
const LOCK = [
  [/some accounts/, 'It still has a Google, Samsung or other account. Remove every account under Settings, Accounts. If one stays, reset the tablet and skip signing in.'],
  [/several users|more than one user/i, 'It has more than one user or a secure folder. Remove them, or reset the tablet.'],
  [/owner.*already|already.*(owner|provisioned|managed)/i, 'Another app or company already manages it. Reset the tablet first.'],
  [/SecurityException|MANAGE_DEVICE_ADMINS/, 'It does not allow this over the cable. On Xiaomi, also turn on "USB debugging (Security settings)" in the developer options.'],
];
const lastLine = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).at(-1)?.slice(0, 200) ?? 'no answer';
const explain = (list, text) => list.find(([sign]) => sign.test(text))?.[1];

export function openCable({ root, apk, tablets, tool = () => findTool(root), patience = 60 }) {
  let job = null;

  async function work(j) {
    const adb = tool();
    if (!adb) throw new UserError('This computer has no "platform-tools" yet, the program from Google that talks to Android over a cable. Download it from developer.android.com/tools/releases/platform-tools and put the folder platform-tools into the folder of this app.');
    if (!existsSync(apk)) throw new UserError('The app for the tablet is missing. It should be tablet/stanza-tablet.apk in the folder of this app.');
    const run = (args, seconds = 30) => new Promise((ok) => execFile(adb, args, { timeout: seconds * 1000, maxBuffer: 5e6 }, (e, out, err) => ok({ good: !e, text: `${out}\n${err}` })));

    // 1. The tablet. It asks once whether this computer may talk to it, so give the person a minute to tap Allow.
    let device;
    for (let tries = 0; ; tries++) {
      const found = [...(await run(['devices'])).text.matchAll(/^(\S+)\t(\w+)/gm)].map(([, id, says]) => ({ id, says })), plugged = found.filter((d) => !d.id.startsWith('emulator-')), list = plugged.length ? plugged : found;
      if (list.length > 1) throw new UserError('More than one Android device is plugged in. Leave only the tablet connected, then try again.');
      if (!list.length) throw new UserError('No tablet found. Plug it in with a USB cable that also carries data and turn on USB debugging on the tablet, then try again.');
      device = list[0];
      if (device.says === 'device') break;
      if (tries >= patience) throw new UserError(device.says === 'unauthorized' ? 'The tablet still waits for Allow. Unplug it, plug it in again and tap Allow on it.' : 'The tablet does not answer. Unplug it, plug it in again and try once more.');
      j.note = 'Tap Allow on the tablet.'; await pause(1000);
    }
    j.note = null;
    const shell = (command, seconds) => run(['-s', device.id, 'shell', command], seconds);
    const [maker, model, version, android, chips] = (await shell('for p in ro.product.manufacturer ro.product.model ro.build.version.sdk ro.build.version.release ro.product.cpu.abilist; do getprop $p; done')).text.split('\n').map((l) => l.trim());
    j.name = [maker, model].filter(Boolean).join(' ').replace(/^./, (c) => c.toUpperCase());
    if (Number(version) < 26) throw new UserError(`This tablet has Android ${android}. The app needs Android 8 or newer.`);
    if (!/arm64-v8a|armeabi-v7a/.test(chips ?? '')) throw new UserError('This tablet has an Intel processor. The app needs an ARM processor, which nearly all tablets have.');

    // 2. The app, or its newer version. What it knows stays on the tablet.
    j.step = 1;
    const put = await run(['-s', device.id, 'install', '-r', '-g', apk], 600);
    if (!/^Success/m.test(put.text)) throw new UserError(explain(INSTALL, put.text) ?? `The app could not be installed: ${lastLine(put.text)}`);

    // 3. The rights to lock the tablet. Without them the app still works, so go on and say what is missing.
    j.step = 2;
    const mine = async () => new RegExp(`Device Owner:[^]{0,300}?${APP.replaceAll('.', '\\.')}`).test((await shell('dumpsys device_policy')).text);
    // Android refuses while there are accounts, and until it has counted them after a start.
    const accounts = async () => [...(await shell('dumpsys account')).text.matchAll(/^\s*Accounts: (\d+)/gm)].reduce((t, [, n]) => t + Number(n), 0);
    for (let tries = 0; !(await mine()); tries++) {
      const { text } = await shell(`dpm set-device-owner ${APP}/.Owner`, 60);
      if (/^Success/m.test(text)) break;
      if (tries < patience && /some accounts/.test(text) && !(await accounts())) { j.note = 'The tablet is still starting. This can take a few minutes.'; await pause(3000); continue; }
      j.open = explain(LOCK, text) ?? `Android says: ${lastLine(text)}`; break;
    }
    j.note = null;

    // 4. The way to this computer. The app gets the code directly, so nobody has to scan it.
    j.step = 3;
    const { id, code } = tablets.add();
    await shell('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard');
    const start = await shell(`am start ${j.open ? `-n ${APP}/.MainActivity` : `-a android.intent.action.MAIN -c android.intent.category.HOME -p ${APP}`} --es code '${code}' --es ping ${id}`);
    if (/^Error/m.test(start.text)) throw new UserError(`The app did not start: ${lastLine(start.text)}`);
    for (let s = 0; !tablets.met(id, !j.open); s++) {
      if (s >= patience && tablets.met(id)) { j.open = 'It has the rights, but the lock is not on. Restart the tablet. If it does not start with this app, set it up again.'; break; }
      if (s >= patience) throw new UserError('The app is on the tablet, but it cannot reach this computer yet. Connect the tablet to the same Wi-Fi as this computer. If this computer asks whether to allow incoming connections, choose Allow. The tablet then connects by itself.');
      await pause(1000);
    }
    j.step = 4;
  }

  function start() {
    if (job && !job.problem && job.step < 4) throw new UserError('A tablet is being set up already.', 409);
    if (!tablets.state().password) throw new UserError('Choose a tablet password first.');
    const j = job = { step: 0, name: null, note: null, open: null, problem: null };
    work(j).catch((e) => { if (!(e instanceof UserError)) console.error(e); j.problem = e instanceof UserError ? e.message : 'Something failed. Check the terminal for details.'; });
    return state();
  }
  // step counts what is finished: found, installed, locked, connected. open says why the tablet could not be locked.
  const state = () => job;
  return { start, state };
}
