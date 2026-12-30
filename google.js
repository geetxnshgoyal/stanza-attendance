// Sign in with Google through Firebase, for people an admin has added. Firebase only proves the email address; who that is
// and what they may do is in staff.
import { createPublicKey, verify } from 'node:crypto';
import { UserError } from './db.js';

const KEYS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
export function openGoogle({ FIREBASE_PROJECT_ID: project }, ask = fetch) {
  let keys = [], until = 0;
  async function keyFor(kid) {
    if (Date.now() > until || !keys.some((k) => k.kid === kid)) {
      const r = await ask(KEYS, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`Google's keys: ${r.status}`);
      keys = (await r.json()).keys; until = Date.now() + 3600e3;
    }
    return keys.find((k) => k.kid === kid);
  }
  const no = () => new UserError('Google did not confirm the sign-in. Try again.', 401);
  /** The email address that Google has confirmed in this token. */
  async function email(token) {
    if (!project) throw new UserError('Google sign-in is not set up on the server yet.', 503);
    const [head, body, sign] = String(token ?? '').slice(0, 5000).split('.'); let h, t;
    try { h = JSON.parse(Buffer.from(head, 'base64url')); t = JSON.parse(Buffer.from(body, 'base64url')); } catch { throw no(); }
    const key = h?.alg === 'RS256' && await keyFor(h.kid), now = Date.now() / 1000;
    if (!key || !verify('RSA-SHA256', Buffer.from(`${head}.${body}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(sign ?? '', 'base64url'))) throw no();
    if (t.aud !== project || t.iss !== `https://securetoken.google.com/${project}` || !(t.exp > now) || !(t.auth_time > now - 600) || t.email_verified !== true || t.firebase?.sign_in_provider !== 'google.com' || !t.email) throw no();
    return t.email.toLowerCase();
  }
  return { email, page: project ? `https://${project}.firebaseapp.com` : null };
}
