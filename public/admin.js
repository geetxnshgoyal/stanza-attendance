const app = document.getElementById('app'), dialog = document.getElementById('dialog');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const moment = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const options = (list, chosen, first) => (first ? `<option value="">${first}</option>` : '') + list.map((o) => `<option value="${esc(o.id)}" ${o.id === chosen ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
let state, hostels = [], tab = 'day', date, month, only = null; // only: the hostel that is picked, null for all
let adding = null, stream = null; // the student getting a face, and the camera while it is on
let clocks = []; // what the page on screen repeats, stopped when another one opens

// Runs a form's action, showing any problem inside the form.
function onSubmit(form, fn) {
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = form.querySelector('.error'), btn = form.querySelector('[type=submit]');
    err.textContent = ''; btn.disabled = true;
    try { await fn(Object.fromEntries(new FormData(form)), form); } catch (e) { if (e.status === 401 && state?.me) return boot(); err.textContent = e.message; } finally { btn.disabled = false; }
  });
}
function openDialog(title, html, submit, work) {
  dialog.innerHTML = `<form class="stack"><h2 id="title">${title}</h2>${html}<p class="error" role="alert"></p><div class="foot"><button type="button" class="btn plain" data-close ${/\?$/.test(title) ? 'autofocus' : ''}>${submit ? 'Cancel' : 'Close'}</button>${submit ? `<button class="btn" type="submit">${submit}</button>` : ''}</div></form>`;
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  if (work) onSubmit(dialog.querySelector('form'), async (v, form) => { await work(v, form); dialog.close(); await render(); });
  else dialog.querySelector('form').onsubmit = (e) => e.preventDefault();
  dialog.showModal();
}
const brand = '<p class="brand"><img src="/nst.svg" alt="Newton School of Technology" width="160" height="40"><img src="/stanza.svg" alt="Stanza Living" width="86" height="52"></p>';
const newPassword = '<label>Password (at least 10 characters)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>';

// Installed on the home screen it opens like an app. Android offers a button for it, the iPhone only its own menu.
let install = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); install = e; });
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installHint = () => installed() ? '' : install ? '<button type="button" class="btn quiet" id="install">Install as an app</button>' : iPhone ? '<p class="tip"><strong>Use it like an app:</strong> in Safari, tap Share, then "Add to Home Screen". On newer iPhones, Share is in the menu beside the address, and "View More" shows the rest.</p>' : '';
const wireInstall = (el) => { const b = el.querySelector('#install'); if (b) b.onclick = async () => { const ask = install; install = null; b.remove(); await ask.prompt(); }; };

function gate() {
  const setup = state.needsSetup;
  app.innerHTML = `<main class="gate"><form class="stack">${brand}
    <h1>${setup ? 'Set up hostel attendance' : 'Hostel attendance'}</h1>
    ${setup ? '<p class="sub">This makes the first admin login. The setup code is in the server\'s settings.</p><label>Setup code<input name="code" required autocomplete="off"></label><label>Your name<input name="name" required maxlength="80" autocomplete="name"></label>' : ''}
    <label>Email<input name="email" type="email" required autocomplete="username"></label>
    ${setup ? newPassword : '<label>Password<input name="password" type="password" required autocomplete="current-password"></label>'}
    <p class="error" role="alert"></p><button class="btn big" type="submit">${setup ? 'Create login' : 'Sign in'}</button>
    ${!setup && state.google ? '<button class="btn big quiet" type="button" id="google">Sign in with Google</button>' : ''}
    ${setup ? '' : '<p class="sub">No login yet, or forgot the password? Ask your admin.</p>'}${installHint()}</form></main>`;
  wireInstall(app);
  if (!matchMedia('(pointer: coarse)').matches) app.querySelector('input').focus(); // on a phone it would look ready for typing without a keyboard
  onSubmit(app.querySelector('form'), async (v) => { await api('POST', setup ? '/api/setup' : '/api/login', { ...v, stay: installed() }); tab = setup ? 'settings' : 'day'; document.activeElement?.blur(); await boot(); scrollTo(0, 0); });
  const g = app.querySelector('#google'); if (!g) return;
  // To Google and back in this same window. state shows on the way back that it was this browser that asked.
  g.onclick = () => { const mine = crypto.randomUUID(); localStorage.setItem('google', mine); location.href = `${state.google}/?state=${mine}`; };
}
/** Coming back from Google, see signin/site/signin.js. Gives what went wrong, if anything. */
async function arrive() {
  const back = new URLSearchParams(location.hash.slice(1)), mine = localStorage.getItem('google'); if (!back.has('token')) return '';
  history.replaceState(null, '', '/'); localStorage.removeItem('google');
  if (!mine || back.get('state') !== mine) return 'The Google sign-in was not started here. Try again.';
  try { await api('POST', '/api/google', { token: back.get('token'), stay: installed() }); return ''; } catch (e) { return e.message; }
}

const tabs = { day: 'Attendance', month: 'Monthly', people: 'Students', tablet: 'Tablets', blocked: 'Refused', settings: 'Settings' }, everyone = ['day', 'month'];
const icons = { day: 'M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M12 6h8M12 12h8M12 18h8', month: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h3M13 14h3', people: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1-4 4-5.5 8-5.5s7 1.5 8 5.5', tablet: 'M6 3h12v18H6zM11 18h2', blocked: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.500-1-8-4-8-9V6zM9.500 9.500l5 5M14.500 9.500l-5 5', settings: 'M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4' };
const initials = (name) => name.split(/\s+/).map((w) => [...w][0] ?? '').slice(0, 2).join('').toUpperCase();
let turn = 0;
async function render() {
  const mine = ++turn;
  stream?.getTracks().forEach((t) => t.stop()); stream = null; clocks.forEach(clearInterval); clocks = [];
  const seen = Object.entries(tabs).filter(([k]) => state.me.admin || everyone.includes(k));
  const main = document.createElement('main');
  try { hostels = await api('GET', '/api/hostels'); await views[tab](main); } catch (e) {
    if (e.status === 401) return boot();
    main.innerHTML = `<p class="error" role="alert">${esc(e.message)}</p>`;
  }
  if (mine !== turn) return; // another page was opened meanwhile
  const from = scrollY;
  app.innerHTML = `<header class="bar">${brand}<span class="away"><button id="me" aria-label="Account of ${esc(state.me.name)}"><span class="long">${esc(state.me.name)}</span><span class="short" aria-hidden="true">${esc(initials(state.me.name))}</span></button><button id="logout" class="long">Sign out</button></span><nav aria-label="Pages">${seen.map(([k, v]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[k]}"/></svg><span>${v}</span></button>`).join('')}</nav></header>`;
  app.append(main); scrollTo(0, from);
  app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; adding = null; render(); scrollTo(0, 0); }));
  const out = async () => { await api('POST', '/api/logout').catch(() => {}); boot(); };
  app.querySelector('#logout').onclick = out;
  app.querySelector('#me').onclick = () => {
    openDialog(esc(state.me.name), `<p class="sub">${esc(state.me.email)}</p><div class="stack account"><button type="button" class="btn quiet" id="password">Change password</button><button type="button" class="btn quiet" id="out">Sign out</button></div>${installHint()}`);
    dialog.querySelector('#out').onclick = out; wireInstall(dialog);
    dialog.querySelector('#password').onclick = () => { dialog.close(); openDialog('Change your password', `<input type="email" hidden autocomplete="username" value="${esc(state.me.email)}"><label>Current password<input name="old" type="password" required autocomplete="current-password"></label>${newPassword}`, 'Change password', (v) => api('PUT', '/api/password', { ...v, stay: installed() })); };
  };
}
const picker = () => hostels.length > 1 ? `<select id="only" aria-label="Hostel">${options(hostels, only, 'All hostels')}</select>` : '';
const wirePicker = (el) => { const s = el.querySelector('#only'); if (s) s.onchange = () => { only = Number(s.value) || null; render(); }; };
const face = (s) => s.face ? `<img src="/api/students/${s.id}/photo?v=${s.face}" alt="" loading="lazy">` : '<i></i>';

const views = {
  // One day: who is marked and who is not, side by side.
  async day(el) {
    const { students, silent, mail } = await api('GET', `/api/day?date=${date}`), list = students.filter((s) => !only || s.hostel_id === only);
    const came = list.filter((s) => s.at).sort((a, b) => (a.at < b.at ? 1 : -1)), not = list.filter((s) => !s.at), absent = not.filter((s) => s.status === 'Absent'), open = absent.filter((s) => s.mailable && s.mail?.state !== 'sent' && s.mail?.state !== 'sending');
    const today = date === state.today, shown = hostels.filter((h) => !only || h.id === only);
    const row = (s) => `<li data-find="${esc(`${s.name} ${s.room}`.toLowerCase())}">${face(s)}<div><strong>${esc(s.name)}</strong><span>${esc(s.hostel)}, room ${esc(s.room)}</span>${s.mail ? `<span class="${s.mail.state === 'failed' ? 'bad' : ''}">${s.mail.state === 'sent' ? `Parent emailed ${moment(s.mail.at)}` : s.mail.state === 'failed' ? `Email failed. ${esc(s.mail.problem)}` : 'Sending the email'}</span>` : s.status === 'Absent' && !s.mailable ? '<span>No parent email saved</span>' : ''}</div>
      <b>${s.at ? clock(s.at) : s.status === 'Absent' ? 'Absent' : ''}${s.corrected ? '<small>corrected</small>' : ''}</b>${state.me.admin ? `<button class="btn plain" data-correct="${s.id}" aria-label="Correct ${esc(s.name)}">Correct</button>` : ''}</li>`;
    el.innerHTML = `<div class="head"><div><h1>${today ? 'Today, ' : ''}${longDate(date)}</h1><p>${new Set(shown.map((h) => h.opens + h.closes)).size === 1 ? `${clock(shown[0].opens)} to ${clock(shown[0].closes)}` : shown.map((h) => `${esc(h.name)} ${clock(h.opens)} to ${clock(h.closes)}`).join(', ')}</p></div>
      <div class="tools">${picker()}<input type="date" aria-label="Date" value="${date}" max="${state.today}"><input type="search" placeholder="Search name or room" aria-label="Search name or room"></div></div>
      ${list.length ? `<div class="meter" role="img" aria-label="${came.length} of ${list.length} marked"><i style="flex:${came.length}"></i><i style="flex:${not.length}"></i></div>
      <div class="two"><section class="came"><header><h2>${came.length} marked</h2></header>${came.length ? `<ul>${came.map(row).join('')}</ul>` : '<p class="none">Nobody yet.</p>'}</section>
      <section class="not"><header><h2>${not.length} not marked</h2>${absent.length ? `<button class="btn" id="mail" ${open.length ? '' : 'disabled'}>${open.length ? `Email ${plural(open.length, 'parent')}` : 'All emails sent'}</button>` : ''}</header>${not.length ? `<ul>${not.map(row).join('')}</ul>` : '<p class="none">Everyone is marked.</p>'}</section></div>`
        : `<div class="empty"><h2>No students for this day</h2><p>${state.me.admin ? 'Add students first. They appear here from that day on.' : 'Students appear here once an admin has added them.'}</p>${state.me.admin ? '<button class="btn" id="first">Add students</button>' : ''}</div>`}`;
    wirePicker(el);
    el.querySelector('[type=date]').onchange = (e) => { if (e.target.value) { date = e.target.value; render(); } };
    const find = el.querySelector('[type=search]'); find.oninput = () => el.querySelectorAll('[data-find]').forEach((li) => { li.hidden = !li.dataset.find.includes(find.value.trim().toLowerCase()); });
    el.querySelectorAll('[data-correct]').forEach((b) => (b.onclick = () => correctForm(list.find((s) => s.id === Number(b.dataset.correct)))));
    const send = el.querySelector('#mail'); if (send) send.onclick = () => mailForm(open, absent, silent.filter((t) => shown.some((h) => h.name === t.hostel)), came.length, mail);
    const first = el.querySelector('#first'); if (first) first.onclick = () => { tab = 'people'; render(); };
    // Live while attendance runs. Outside of that nothing changes, and the database can sleep.
    if (today) clocks.push(setInterval(() => { if (!document.hidden && !dialog.open && !find.value && document.activeElement?.closest('main') == null && running()) render(); }, 15_000));
  },

  async month(el) {
    const { dates, people } = await api('GET', `/api/month?month=${month}`), list = people.filter((s) => !only || s.hostel_id === only), sum = (s, k) => s.days.filter((d) => d.status === k).length;
    const title = new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }), letter = { Marked: '✓', Absent: 'A' };
    el.innerHTML = `<div class="head"><div><h1>${title}</h1><p>✓ marked, A absent</p></div><div class="tools">${picker()}<input type="month" aria-label="Month" value="${month}" max="${state.today.slice(0, 7)}">${list.length ? `<a class="btn" href="/api/export.csv?month=${month}">Download for Excel</a>` : ''}</div></div>
      ${list.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Attendance by day"><table class="grid"><thead><tr><th>Student</th><th>Marked</th><th>Absent</th>${dates.map((d) => `<th>${Number(d.slice(8))}</th>`).join('')}</tr></thead><tbody>${list.map((s) => `<tr><td><strong>${esc(s.name)}</strong> <span class="sub">${esc(s.room)}</span></td><td>${sum(s, 'Marked')}</td><td>${sum(s, 'Absent')}</td>${s.days.map((d) => `<td class="${d.status === 'Marked' ? 'yes' : d.status === 'Absent' ? 'no' : ''}" title="${esc([longDate(d.date), d.status, clock(d.at)].filter(Boolean).join(', '))}">${letter[d.status] ?? ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h2>No attendance for this month</h2><p>Pick another month.</p></div>'}`;
    wirePicker(el);
    el.querySelector('[type=month]').onchange = (e) => { if (/^\d{4}-\d\d$/.test(e.target.value)) { month = e.target.value; render(); } };
  },

  async people(el) {
    if (adding) return addView(el);
    const all = await api('GET', '/api/students'), list = all.filter((s) => !only || s.hostel_id === only), faceless = list.filter((s) => !s.face);
    el.innerHTML = `<div class="head"><div><h1>Students</h1><p>${plural(list.length, 'student')}${faceless.length ? `. ${faceless.length} without a face cannot scan yet` : ''}.</p></div><div class="tools">${picker()}<input type="search" placeholder="Search name or room" aria-label="Search name or room"><button class="btn quiet" id="paste">Paste a list</button><button class="btn" id="add">Add student</button></div></div>
      ${list.length ? `<div class="scroll"><table class="cards compact"><thead><tr><th>Student</th><th>Hostel</th><th>Room</th><th>Parent's email</th><th></th></tr></thead><tbody>${[...faceless, ...list.filter((s) => s.face)].map((s) => `<tr data-find="${esc(`${s.name} ${s.room}`.toLowerCase())}"><td class="main who">${face(s)}<strong>${esc(s.name)}</strong></td><td data-k="Hostel">${esc(s.hostel)}</td><td data-k="Room">${esc(s.room)}</td><td data-k="Parent's email" class="mail ${s.parent_email ? '' : 'none'}">${esc(s.parent_email) || '–'}</td>
        <td class="act"><button class="btn ${s.face ? 'plain' : ''}" data-face="${s.id}">${s.face ? 'New photo' : 'Add face'}</button><button class="btn plain" data-edit="${s.id}">Edit</button><button class="btn plain danger" data-del="${s.id}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h2>No students yet</h2><p>Paste the whole list from Excel first, then add each face. Or add students one by one.</p></div>'}`;
    wirePicker(el);
    const on = (k, fn) => el.querySelectorAll(`[data-${k}]`).forEach((b) => (b.onclick = () => fn(all.find((s) => s.id === Number(b.dataset[k])))));
    on('face', (s) => { adding = s; render(); }); on('edit', studentForm); on('del', removeForm);
    el.querySelector('#add').onclick = () => { adding = {}; render(); }; el.querySelector('#paste').onclick = pasteForm;
    const find = el.querySelector('[type=search]'); find.oninput = () => el.querySelectorAll('[data-find]').forEach((tr) => { tr.hidden = !tr.dataset.find.includes(find.value.trim().toLowerCase()); });
  },

  async tablet(el) {
    const first = await api('GET', '/api/tablets'); let pairing = null;
    const bypass = '<label>Bypass code (6 to 12 digits)<input name="password" type="password" inputmode="numeric" pattern="[0-9]{6,12}" title="6 to 12 digits" required autocomplete="off"></label><label>Repeat it<input name="again" type="password" inputmode="numeric" required autocomplete="off"></label>';
    const save = async (v) => { if (v.password !== v.again) throw new Error('The two codes do not match.'); await api('PUT', '/api/tablets/password', { password: v.password }); };
    el.innerHTML = `<div class="head"><div><h1>Tablets</h1><p>One for each hostel. They only scan. To leave the app, hold a finger on its screen for three seconds and type the bypass code.</p></div>${first.password ? '<div class="tools"><button class="btn quiet" id="change">Change bypass code</button></div>' : ''}</div>
      ${first.password ? `<div class="halls">${hostels.map((h) => `<section data-hall="${h.id}"></section>`).join('')}</div><p class="sub">New tablet? Install the app with the cable first, see "Tablets" in README.md. Tablets check for changes every half hour, and every 15 seconds while attendance runs.</p>` : `<form class="sheet stack"><h2>First, choose a bypass code</h2><p>Nobody can close, change or remove the app on a tablet without it.</p>${bypass}<p class="error" role="alert"></p><button class="btn" type="submit">Save bypass code</button></form>`}`;
    if (!first.password) return onSubmit(el.querySelector('form'), async (v) => { await save(v); await render(); });
    el.querySelector('#change').onclick = () => openDialog('Change the bypass code', `<p>Connected tablets take it over at their next contact.</p>${bypass}`, 'Save bypass code', save);
    const show = ({ tablets }) => {
      for (const h of hostels) {
        const box = el.querySelector(`[data-hall="${h.id}"]`), html = `<h2>${esc(h.name)}</h2>${tablets.filter((t) => t.hostel_id === h.id).map(({ id, seen, removed, about: a }) => `<div class="device"><strong>${esc(a.name)}</strong><dl><dt>Exit</dt><dd class="${a.locked ? '' : 'bad'}">${a.locked ? 'Locked' : 'Not locked. Set it up by cable.'}</dd><dt>Last contact</dt><dd>${removed ? 'Disconnects at its next contact' : moment(seen)}</dd><dt>Battery</dt><dd class="${a.battery < 25 && !a.power ? 'bad' : ''}">${Number(a.battery)}%${a.power ? ', charging' : ''}</dd></dl>${removed ? '' : `<button class="btn plain danger" data-off="${esc(id)}" data-name="${esc(a.name)}">Disconnect</button>`}</div>`).join('') || '<p class="none">No tablet connected.</p>'}<button class="btn quiet" data-code>Connect a tablet</button>`;
        if (box.dataset.html === html) continue; // only when something changed, so that a button does not vanish under the mouse
        box.innerHTML = box.dataset.html = html;
        box.querySelectorAll('[data-off]').forEach((b) => (b.onclick = () => openDialog(`Disconnect ${esc(b.dataset.name)}?`, '<p>The tablet forgets the students and stops scanning at its next contact. Attendance it already sent stays.</p>', 'Disconnect', () => api('DELETE', `/api/tablets/${b.dataset.off}`))));
        box.querySelector('[data-code]').onclick = async () => {
          const { id, code } = await api('POST', '/api/tablets', { hostel_id: h.id }); let n = 0; pairing = id;
          openDialog(`Connect a tablet to ${esc(h.name)}`, '<div class="code"></div><p>Hold the tablet\'s front camera in front of this code. It works for 15 minutes and for one tablet.</p>');
          const draw = () => { const c = dialog.querySelector('.code'); if (c) c.innerHTML = qr(code, n++ % 4); };
          draw(); clocks.push(setInterval(draw, 2500), setInterval(async () => { if (!dialog.open || !pairing) return; const now = await api('GET', '/api/tablets').catch(() => null); if (now) show(now); if (now?.tablets.some((t) => t.id === pairing)) { pairing = null; dialog.close(); } }, 2000));
        };
      }
    };
    show(first);
  },

  async blocked(el) {
    const rows = await api('GET', '/api/blocked'), part = (v) => `${Math.round(v * 100)}%`, why = { screen: 'Phone or screen', photo: 'Printed photo', unsure: 'Could not confirm a real face' };
    el.innerHTML = `<div class="head"><div><h1>Refused scans</h1><p>Someone held up a photo or a phone, or the tablet could not be sure. No pictures are kept.</p></div></div>
      ${rows.length ? `<div class="scroll"><table class="cards"><thead><tr><th>When</th><th>Hostel</th><th>Looked like</th><th>Seen as</th><th>Tries</th><th>Readings</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="main">${moment(r.at)}</td><td data-k="Hostel">${esc(r.hostel)}</td><td data-k="Looked like">${r.name ? `<strong>${esc(r.name)}</strong> <span class="sub">${esc(r.room)}</span>` : 'Nobody registered'}</td><td data-k="Seen as">${why[r.reason]}</td><td data-k="Tries">${r.tries}</td><td data-k="Readings">Skin ${part(r.detail.real)}, movement ${r.detail.move.toFixed(1)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h2>Nothing refused</h2><p>Photos and phones held up to a tablet appear here.</p></div>'}`;
  },

  async settings(el) {
    const [s, staff] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/staff')]), hall = (id) => hostels.find((h) => h.id === id)?.name ?? 'All hostels';
    el.innerHTML = `<div class="head"><h1>Settings</h1></div>
      <section class="part"><div><h2>Hostels and times</h2><p>Tablets mark attendance only between these times, every day.</p></div><div class="stack">${hostels.map((h) => `<form class="hall" data-id="${h.id}"><label>Name<input name="name" value="${esc(h.name)}" required maxlength="60"></label><label>Starts<input type="time" name="opens" value="${h.opens}" required></label><label>Ends<input type="time" name="closes" value="${h.closes}" required></label><button class="btn quiet" type="submit">Save</button><p class="error" role="alert"></p></form>`).join('')}<button class="btn plain" id="hall">Add a hostel</button></div></section>
      <section class="part"><div><h2>Logins</h2><p>Admins do everything. Management and teachers see all hostels and email parents. A warden does the same for one hostel.</p></div><div class="stack"><ul class="people">${staff.map((p) => `<li><div><strong>${esc(p.name)}</strong><span>${esc(p.email)}</span><span>${p.admin ? 'Admin' : p.hostel_id ? `Warden, ${esc(hall(p.hostel_id))}` : 'Management or teacher, all hostels'}</span></div><button class="btn plain" data-reset="${p.id}">New password</button>${p.id === state.me.id ? '' : `<button class="btn plain danger" data-del="${p.id}">Remove</button>`}</li>`).join('')}</ul><button class="btn quiet" id="login">Add a login</button></div></section>
      <form class="part" id="mail"><div><h2>Email to parents</h2><p>${s.mail_from ? `Sent from ${esc(s.mail_from)}.` : 'Not connected yet. Add the SMTP details to the server\'s settings, see README.md.'}</p><p>These words are filled in: {name}, {room}, {hostel}, {date}, {company}.</p></div><div class="stack"><label>Subject<input name="mail_subject" value="${esc(s.mail_subject)}" required maxlength="200"></label><label>Text<textarea name="mail_text" rows="11" required maxlength="5000">${esc(s.mail_text)}</textarea></label><p class="error" role="alert"></p><div class="foot"><span role="status"></span>${s.mail_from ? '<button type="button" class="btn plain" id="example">Send me an example</button>' : ''}<button class="btn" type="submit">Save email</button></div></div></form>
      <form class="part" id="rules"><div><h2>Scanning</h2><p>Change these only if real students are refused, or someone gets mixed up.</p></div><div class="stack"><label>Name on the tablet<input name="company" value="${esc(s.company)}" required maxlength="80"></label>
        <label>Face matching<select name="matching">${options([{ id: 'strict', name: 'Strict: fewer mix-ups, more retries' }, { id: 'normal', name: 'Normal' }, { id: 'relaxed', name: 'Relaxed: fewer retries, more mix-ups' }], s.matching)}</select></label>
        <label>Real face check<select name="real_check">${options([{ id: 'normal', name: 'Normal' }, { id: 'strict', name: 'Strict: slower, may refuse real students in poor light' }, { id: 'off', name: 'Off: a photo can mark attendance' }], s.real_check)}</select></label><p class="error" role="alert"></p><div class="foot"><span role="status"></span><button class="btn" type="submit">Save scanning</button></div></div></form>`;
    const saved = (form) => { form.querySelector('[role=status]').textContent = 'Saved'; };
    el.querySelectorAll('.hall').forEach((f) => onSubmit(f, async (v) => { await api('PUT', `/api/hostels/${f.dataset.id}`, v); const b = f.querySelector('button'); b.textContent = 'Saved'; setTimeout(() => { b.textContent = 'Save'; }, 2000); }));
    for (const id of ['#mail', '#rules']) onSubmit(el.querySelector(id), async (v, form) => { await api('PUT', '/api/settings', v); saved(form); });
    el.querySelector('#hall').onclick = () => openDialog('Add a hostel', '<label>Name<input name="name" required maxlength="60"></label><div class="pair"><label>Starts<input type="time" name="opens" value="20:00" required></label><label>Ends<input type="time" name="closes" value="22:00" required></label></div>', 'Add hostel', (v) => api('POST', '/api/hostels', v));
    el.querySelector('#login').onclick = () => openDialog('Add a login', `<label>Name<input name="name" required maxlength="80" autocomplete="off"></label><label>Email<input name="email" type="email" required autocomplete="off"></label><label>Role<select name="role">${options([...hostels.map((h) => ({ id: `${h.id}`, name: `Warden of ${h.name}` })), { id: 'all', name: 'Management or teacher: all hostels' }, { id: 'admin', name: 'Admin: everything, also students and settings' }])}</select></label>${state.google ? newPassword.replace('Password (at least 10 characters)', 'Password<small>Leave it empty if they sign in with Google.</small>').replace(' required', '') : `${newPassword}<p class="sub">Tell them the password in person. They can change it by clicking their name.</p>`}`, 'Add login', ({ role, ...v }) => api('POST', '/api/staff', { ...v, admin: role === 'admin', hostel_id: Number(role) || null }));
    el.querySelectorAll('[data-reset]').forEach((b) => (b.onclick = () => { const p = staff.find((x) => x.id === Number(b.dataset.reset)); openDialog(`New password for ${esc(p.name)}`, `<p>They are signed out everywhere.</p>${newPassword}`, 'Save password', (v) => api('PUT', `/api/staff/${p.id}/password`, v)); }));
    el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => { const p = staff.find((x) => x.id === Number(b.dataset.del)); openDialog(`Remove ${esc(p.name)}?`, '<p>They are signed out and can no longer sign in.</p>', 'Remove login', () => api('DELETE', `/api/staff/${p.id}`)); }));
    const ex = el.querySelector('#example'); if (ex) ex.onclick = async () => { const f = el.querySelector('#mail'), says = f.querySelector('[role=status]'), err = f.querySelector('.error'); err.textContent = ''; says.textContent = 'Sending'; ex.disabled = true; try { says.textContent = `Sent to ${(await api('POST', '/api/mail/test')).to}`; } catch (e) { says.textContent = ''; err.textContent = e.message; } finally { ex.disabled = false; } };
  },
};

// Is attendance running anywhere now, give or take ten minutes?
function running() {
  const t = new Date(Date.now() + 5.5 * 3600e3), now = t.getUTCHours() * 60 + t.getUTCMinutes(), min = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3));
  return hostels.some((h) => now >= min(h.opens) - 10 && now <= min(h.closes) + 10);
}

// Adds a student from photos or at the camera. With an existing student in adding, gives them a new face.
function addView(el) {
  const who = adding.id ? adding : null, back = () => { adding = null; render(); };
  el.innerHTML = `<div class="head"><div><h1>${who ? `Face of ${esc(who.name)}` : 'Add a student'}</h1><p>${who ? `${esc(who.hostel)}, room ${esc(who.room)}` : 'The student can scan at their hostel\'s tablet right after.'}</p></div><button class="btn plain" id="back">Back to students</button></div>
    <form class="add"><div class="stack">
      ${who ? '' : `<label>Name<input name="name" required maxlength="80" autocomplete="off" autocapitalize="words"></label><div class="pair"><label>Hostel<select name="hostel_id" required>${options(hostels, adding.hostel_id ?? only)}</select></label><label>Room<input name="room" required maxlength="20" autocomplete="off" autocapitalize="characters"></label></div>
      <label>Parent's email<small>Optional. Separate two addresses with a comma.</small><input name="parent_email" type="email" multiple maxlength="400" autocomplete="off"></label>`}
      <fieldset class="how"><legend>Face</legend><label><input type="radio" name="how" value="photo" checked><span>Upload photos</span></label><label><input type="radio" name="how" value="live"><span>Use the camera</span></label></fieldset>
      <div id="byPhoto"><label class="drop"><input type="file" accept="image/*" multiple><strong>Choose photos</strong><small>Clear, from the front, only this student. Two or three make scanning more reliable.</small></label></div>
      <section class="view" id="view" aria-label="Camera" hidden><div class="cam" id="cam"><video id="video" muted playsinline></video><div class="frame" id="frame"></div></div><div class="prompt"><p id="prompt" role="status"></p><div class="tools"><button class="btn big" type="button" id="snap" disabled>Take photo</button><button class="btn plain" type="button" id="flip" hidden>Switch camera</button></div></div></section>
      <ul class="shots" id="shots"></ul>
      <label class="check"><input type="checkbox" name="agree" required><span>The student agreed that their photo and face data are stored for attendance. For anyone under 18, a parent agreed.</span></label>
      <p class="error" role="alert"></p><button class="btn big" type="submit">${who ? 'Save face' : 'Add student'}</button></div>
      </form>`;
  const form = el.querySelector('form'), view = el.querySelector('#view'), err = el.querySelector('.error'), send = el.querySelector('[type=submit]'), files = el.querySelector('[type=file]'), drop = el.querySelector('.drop'), snap = el.querySelector('#snap'), prompt = el.querySelector('#prompt'), flip = el.querySelector('#flip');
  let side = matchMedia('(pointer: coarse)').matches ? 'environment' : 'user'; // on a phone the one on the back, to photograph someone else
  const live = () => form.elements.how.value === 'live', here = () => form.isConnected, off = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
  let photos = [];
  Face.load().catch(() => {}); // starts while the form is filled in
  el.querySelector('#back').onclick = back;

  const showPhotos = () => {
    el.querySelector('#shots').innerHTML = photos.map((p, i) => `<li><img src="${p.photo}" alt="Photo ${i + 1}"><button type="button" class="btn plain" data-i="${i}">Remove</button></li>`).join('');
    el.querySelectorAll('#shots [data-i]').forEach((b) => (b.onclick = () => { photos.splice(b.dataset.i, 1); showPhotos(); }));
  };
  const loading = (part) => (part < 1 ? `Getting the face reader ready, ${Math.round(part * 100)}%. Only the first time on this device.` : 'Starting the face reader, this can take a moment');
  // Photos from files and from the camera go the same way. say shows how far it is.
  async function take(list, say) {
    err.textContent = ''; send.disabled = snap.disabled = true; drop.classList.add('busy');
    const usual = say.textContent;
    try {
      say.textContent = 'Getting the face reader ready';
      await Face.load((part) => { say.textContent = loading(part); });
      say.textContent = 'Reading the photo';
      for (const file of [...list].slice(0, 3)) {
        const p = await Face.upload(file);
        if (photos[0] && Face.distance(photos[0].shots[0], p.shots[0]) > Face.SAME) throw new Error(`Another person is in ${file.name}. Use photos of one student.`);
        photos = [...photos, p].slice(-3); showPhotos();
      }
      return true;
    } catch (e) { err.textContent = e.message; return false; } finally { say.textContent = usual; send.disabled = false; snap.disabled = !stream; drop.classList.remove('busy'); files.value = ''; }
  }
  const label = drop.querySelector('strong');
  files.onchange = () => take(files.files, label);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); take([...e.dataTransfer.files], label); };

  const say = (text, tone = '') => { prompt.textContent = text; view.dataset.tone = tone; };
  async function camera() {
    try {
      say('Starting the camera');
      view.dataset.side = side;
      const s = await Face.camera(view.querySelector('video'), side);
      if (!here() || !live()) return s.getTracks().forEach((t) => t.stop());
      stream = s; snap.disabled = false; flip.hidden = !matchMedia('(pointer: coarse)').matches; say('Face straight ahead, then take the photo'); view.scrollIntoView({ block: 'end', behavior: 'smooth' });
    } catch (e) { if (here()) say(e.message, 'bad'); }
  }
  flip.onclick = () => { side = side === 'user' ? 'environment' : 'user'; off(); snap.disabled = true; camera(); };
  snap.onclick = async () => {
    const file = await Face.snap(view.querySelector('video')), good = await take([file], prompt);
    if (!here() || !live()) return;
    if (good) say(photos.length < 3 ? `${plural(photos.length, 'photo')} taken. One or two more make scanning more reliable.` : 'Three photos taken. Save them now.', 'good');
    else { say(err.textContent, 'bad'); err.textContent = ''; }
  };
  form.querySelectorAll('[name=how]').forEach((r) => (r.onchange = () => { err.textContent = ''; view.hidden = !live(); el.querySelector('#byPhoto').hidden = live(); off(); snap.disabled = true; if (live()) camera(); }));

  onSubmit(form, async ({ name, room, hostel_id, parent_email }) => {
    if (!photos.length) throw new Error(live() ? 'Take a photo first.' : 'Choose at least one photo first.');
    const shot = { descriptors: photos.flatMap((p) => p.shots), photo: photos[0].photo };
    const { alike } = await (who ? api('PUT', `/api/students/${who.id}/face`, shot) : api('POST', '/api/students', { name, room, hostel_id, parent_email, agree: true, ...shot }));
    off(); if (!here()) return;
    el.innerHTML = `<div class="added" role="status"><img src="${shot.photo}" alt=""><div><h1>${esc(who?.name ?? name)}</h1><p>Room ${esc(who?.room ?? room)}</p><p><strong>${who ? 'Face saved.' : 'Added.'}</strong></p>${alike ? `<p class="bad">Looks a lot like ${esc(alike)}. If they are the same person, remove one of them.</p>` : ''}<div class="tools"><button class="btn" id="more">Add another student</button><button class="btn plain" id="back">Back to students</button></div></div></div>`;
    el.querySelector('#more').onclick = () => { adding = { hostel_id: Number(who?.hostel_id ?? hostel_id) }; render(); }; el.querySelector('#back').onclick = back;
  });
}

function studentForm(s) {
  openDialog('Edit student', `<label>Name<input name="name" value="${esc(s.name)}" required maxlength="80"></label><div class="pair"><label>Hostel<select name="hostel_id">${options(hostels, s.hostel_id)}</select></label><label>Room<input name="room" value="${esc(s.room)}" required maxlength="20"></label></div>
    <label>Joined<input type="date" name="joined" value="${esc(s.joined)}" required></label><label>Parent's email<small>Optional. Separate two addresses with a comma.</small><input name="parent_email" type="email" multiple maxlength="400" autocomplete="off" value="${esc(s.parent_email)}"></label>`, 'Save student', (v) => api('PUT', `/api/students/${s.id}`, v));
}
const removeForm = (s) => openDialog(`Remove ${esc(s.name)}?`, '<p>Their photo, face data and parent\'s email are erased, and they can no longer scan. Past attendance stays in the register.</p>', 'Remove student', () => api('DELETE', `/api/students/${s.id}`));
const correctForm = (s) => openDialog(`Correct ${esc(s.name)}`, `<p>${longDate(date)}</p><label>Marked at<input type="time" name="at" value="${s.at?.slice(0, 5) ?? ''}"></label><p class="sub">Clear the time to remove this day's attendance.</p>`, 'Save correction', (v) => api('PUT', '/api/attendance', { student_id: s.id, date, at: v.at }));

// Rows copied from Excel come as lines with tabs. Lines with commas work too.
function pasteForm() {
  openDialog('Paste a list of students', `<p>Copy the rows in Excel and paste them here, in this order: name, room, hostel, parent's email. The last two may be missing.</p><label>Students<textarea name="text" rows="10" required spellcheck="false"></textarea></label><label>Hostel for rows without one<select name="hostel_id">${options(hostels, only)}</select></label><p class="sub">Faces are added afterwards, one by one. Students who are on the list already are skipped.</p>`, 'Add students', async (v) => {
    const rows = v.text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(l.includes('\t') ? '\t' : ',').map((c) => c.trim().replace(/^"(.*)"$/, '$1')));
    if (/^(student )?name$/i.test(rows[0]?.[0] ?? '')) rows.shift(); // the heading
    await api('POST', '/api/students/import', { rows: rows.map(([name, room, hostel, ...mail]) => ({ name, room, hostel, parent_email: mail.join(', '), hostel_id: v.hostel_id })) });
  });
}

// Before anything goes out it shows to whom, and what might be wrong with the list.
async function mailForm(open, absent, silent, came, ready) {
  const t = await api('GET', '/api/mail'), s = open[0], none = absent.filter((x) => !x.mailable).length, values = { name: s.name, room: s.room, hostel: s.hostel, date: new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }), company: t.company }, fill = (x) => esc(x.replace(/\{(name|room|hostel|date|company)\}/g, (_, k) => values[k]));
  const doubt = [...silent.map((x) => `The tablet of ${esc(x.hostel)} has not been in contact since ${moment(x.seen)}. It may still have marks for this day.`), ...(came ? [] : ['Nobody at all was marked. Was it a holiday?'])];
  openDialog(`Email ${plural(open.length, 'parent')}`, `${ready ? '' : '<p class="hint">Email is not connected yet. An admin has to add the SMTP details to the server\'s settings.</p>'}${doubt.map((d) => `<p class="hint">${d}</p>`).join('')}
    <details><summary>Choose who gets it</summary><div class="pick">${open.map((x) => `<label class="check"><input type="checkbox" name="id" value="${x.id}" checked><span>${esc(x.name)}, room ${esc(x.room)}</span></label>`).join('')}</div></details>
    <div class="letter"><strong>${fill(t.mail_subject)}</strong><p>${fill(t.mail_text)}</p></div>${none ? `<p class="sub">${plural(none, 'absent student has', 'absent students have')} no parent email saved.</p>` : ''}<p role="status"></p>`, 'Send emails', async (_, form) => {
    const ids = new FormData(form).getAll('id').map(Number), says = form.querySelector('[role=status]'); let sent = 0, failed = 0;
    if (!ids.length) throw new Error('Choose at least one student.');
    for (let i = 0; i < ids.length; i += 25) {
      says.textContent = `Sending, ${sent} of ${ids.length}`;
      const r = await api('POST', '/api/mail', { date, ids: ids.slice(i, i + 25) }); sent += r.sent; failed += r.failed;
      if (r.problem) { says.textContent = ''; throw new Error(`${r.problem} ${sent} sent.`); }
    }
  });
  if (!ready) dialog.querySelector('[type=submit]').disabled = true;
}

async function boot() {
  dialog.close();
  try {
    const trouble = await arrive();
    state = await api('GET', '/api/state'); date ??= state.today; month ??= state.today.slice(0, 7);
    if (state.me) await render(); else { gate(); app.querySelector('.error').textContent = trouble; }
  } catch (e) { app.innerHTML = `<main class="gate"><p class="error" role="alert">${esc(e.message)}</p></main>`; }
}
// Someone comes back to the app, maybe the next day: show how it is now.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !state?.me || dialog.open || !everyone.includes(tab) || document.activeElement?.closest('main')) return;
  try { const was = state.today; state = await api('GET', '/api/state'); if (!state.me) return gate(); if (date === was) date = state.today; if (month === was.slice(0, 7)) month = state.today.slice(0, 7); await render(); } catch { /* offline for a moment, so what is there stays */ }
});
boot();
