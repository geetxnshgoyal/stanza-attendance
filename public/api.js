async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw new Error('The server cannot be reached. Check the internet connection, then try again.'); }
  const data = await res.json().catch(() => ({ error: 'The server gave no proper answer. Try again in a moment.' }));
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')}\u00a0${h < 12 ? 'am' : 'pm'}`; };
