// Real face, or a photo or screen of one? Nobody is asked to do anything: the page only watches.
//   Texture   two MiniFASNet models tell skin from paper and from screens
//   Device    a detector looks for a phone, tablet, laptop, book or print around the face
//   Movement  eyes blink and a head turns in 3D; a photo moves as one flat sheet
// The limits come from recorded clips of real people and of fakes, see README.md.
// Shared by the pages, the server and the tests.
globalThis.Real = (() => {
  const LEVELS = { normal: { real: 0.5, move: 1 }, strict: { real: 0.8, move: 1.2 } };
  const FAKE = 0.5, DEVICE = 0.4, SURE = 0.8, SIDE = 0.35, BLINK = 1.5, LIMITS = {
    wander: 0.06, usual: 0.1, shut: 0.7, open: 0.88, blink: 550, jerk: 0.2,
    calm: { shut: 0.84, open: 0.9, blink: 800, moved: 0.05, side: 0.25, times: 5 }, // for a head that keeps still
  };
  const WHY = {
    screen: 'This looks like a phone or a screen. Come to the camera yourself.',
    photo: 'This looks like a printed photo. Come to the camera yourself.',
    unsure: 'Could not confirm a real face. Stand in good light and look at the camera.',
  };
  const num = (v, hi = 99) => (Number.isFinite(v) ? Math.min(hi, Math.max(0, v)) : 0);

  // What the readings so far say: 'real', 'fake' with a reason, or 'look' when more pictures are needed.
  function decide(readings, level = 'normal') {
    const n = num(readings?.n, 1000), real = num(readings?.real, 1), paper = num(readings?.paper, 1), screen = num(readings?.screen, 1);
    const device = num(readings?.device, 1), move = num(readings?.move), seconds = num(readings?.seconds), checked = Number.isFinite(readings?.device);
    const seen = Object.fromEntries(['lids', 'turn', 'size'].map((k) => [k, num(readings?.[k], 9999)])); // only for the security log
    const is = (state, reason) => ({ state, reason, score: real, detail: { n, real, paper, screen, device, move, seconds, ...seen } });
    if (level === 'off') return is(n >= 3 ? 'real' : 'look');
    if (device >= DEVICE) return is('fake', 'screen');
    if ((n >= 8 && real < FAKE / 2) || (n >= 14 && real < FAKE)) return is('fake', paper > screen ? 'photo' : 'screen');
    const want = LEVELS[level] ?? LEVELS.normal, need = want.move * (real < SURE ? 1.4 : 1); // less certain skin needs more proof
    return is(checked && n >= 8 && real >= want.real && move >= need ? 'real' : 'look');
  }

  // Points spread over the 468 point face mesh p(i), ending with the four eye corners.
  const RIG = [10, 338, 297, 109, 67, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 2, 98, 327, 129, 358, 234, 454, 127, 356, 93, 323, 132, 361, 58, 288, 172, 397, 152, 148, 377, 50, 280, 205, 425, 117, 346, 123, 352, 70, 300, 105, 334, 33, 133, 362, 263];
  const shape = (p) => RIG.flatMap((i) => [p(i).x, p(i).y]);

  const at = (list, part) => { const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * part))]; };
  // The best flat stretch, turn and shift from points a to points b.
  function flat(a, b) {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], X = [0, 0, 0], Y = [0, 0, 0];
    for (let i = 0; i < a.length; i += 2) {
      const r = [a[i], a[i + 1], 1];
      for (let j = 0; j < 3; j++) { for (let k = 0; k < 3; k++) M[j][k] += r[j] * r[k]; X[j] += r[j] * b[i]; Y[j] += r[j] * b[i + 1]; }
    }
    const solve = (right) => {
      const A = M.map((r, i) => [...r, right[i]]);
      for (let i = 0; i < 3; i++) {
        let best = i;
        for (let j = i + 1; j < 3; j++) if (Math.abs(A[j][i]) > Math.abs(A[best][i])) best = j;
        [A[i], A[best]] = [A[best], A[i]];
        for (let j = 0; j < 3; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let k = i; k < 4; k++) A[j][k] -= f * A[i][k]; }
      }
      return A.map((r, i) => r[3] / r[i]);
    };
    return [solve(X), solve(Y)];
  }
  const between = (p) => Math.hypot(p.at(-2) - p.at(-8), p.at(-1) - p.at(-7)); // the outer corners of the eyes
  // How far the face moved from one look to the next, compared with the distance between the eyes.
  const travel = (a, b) => a.reduce((t, _, i) => (i % 2 ? t : t + Math.hypot(b[i] - a[i], b[i + 1] - a[i + 1])), 0) / (a.length / 2) / between(a);
  // A blink: both eyes shut and open again within a moment. Tilting a photo changes them slowly, and a
  // jerk blurs them, so a head that moves has to blink clearly. Somebody who sits still and looks straight
  // ahead often blinks slowly or only halfway: that counts when it stands out from how much the reading trembles.
  function blinked(looks) {
    const usual = [0, 1].map((k) => at(looks.map((s) => s.open[k]), 0.5)), { calm } = LIMITS;
    if (Math.min(...usual) < LIMITS.usual) return false; // eyes that are nearly shut all the time only tremble
    const eyes = looks.map(({ t, open, points, turn = 1, nod = 1 }, i) => ({ t, v: Math.max(open[0] / usual[0], open[1] / usual[1]), side: Math.max(Math.abs(turn), Math.abs(nod)), moved: i ? travel(looks[i - 1].points, points) : 0 }));
    const trembling = at(eyes.slice(1).map((e, i) => Math.abs(e.v - eyes[i].v)), 0.5);
    const open = (i, limit) => [eyes.slice(0, i).findLastIndex((e) => e.v > limit), eyes.findIndex((e, k) => k >= i && e.v > limit)];
    return eyes.some(({ v, moved }, i) => {
      if (v < LIMITS.shut && moved <= LIMITS.jerk && !(eyes[i + 1]?.moved > LIMITS.jerk)) {
        const [a, b] = open(i, LIMITS.open);
        if (a >= 0 && b >= 0 && eyes[b].t - eyes[a].t <= LIMITS.blink) return true;
      }
      if (v >= calm.shut || 1 - v < calm.times * trembling) return false;
      const [a, b] = open(i, calm.open);
      return a >= 0 && b >= 0 && eyes[b].t - eyes[a].t <= calm.blink && eyes.slice(a, b + 1).every((e) => e.moved <= calm.moved && e.side <= calm.side);
    });
  }
  // How far the head turned. Every picture is first laid flat onto the middle one, so waving, tilting or
  // turning a photo cancels out and only what a flat sheet cannot do is left.
  function wander(looks) {
    const ref = looks[looks.length >> 1].points, width = between(ref);
    const laid = looks.map(({ points: q }) => { const [u, v] = flat(q, ref); return q.map((_, i) => (i % 2 ? v[0] * q[i - 1] + v[1] * q[i] + v[2] : u[0] * q[i] + u[1] * q[i + 1] + u[2])); });
    const soft = laid.map((_, i) => { const near = laid.slice(Math.max(0, i - 1), i + 2); return ref.map((_, k) => near.reduce((t, s) => t + s[k], 0) / near.length); });
    // The average distance the points still travel, compared with the distance between the eyes.
    return ref.reduce((t, _, k) => { const c = soft.map((s) => s[k]); return t + at(c, 0.92) - at(c, 0.08); }, 0) / ref.length / width;
  }
  // Collects looks at one person over time and sums them up as readings.
  // move is the head turn in the last two seconds, or a blink in the last four. 1 is convincing.
  function watch(now = () => performance.now()) {
    const from = now(), skin = [], seen = { lids: 1, turn: 0, size: 0 };
    let device = null, looks = [], blink = -Infinity; // device is null until the detector has looked once
    // How much of a blink and a turn there was at best. The log shows it when somebody could not be confirmed.
    const note = (move) => {
      const last = looks.at(-1);
      seen.size = Math.round(between(last.points)); seen.turn = Math.max(seen.turn, move);
      if (travel(looks.at(-2).points, last.points) <= LIMITS.jerk) seen.lids = Math.min(seen.lids, Math.max(...[0, 1].map((k) => last.open[k] / at(looks.map((s) => s.open[k]), 0.5))));
    };
    return {
      add({ real, paper, screen, turn, nod = 0, points, open }) {
        // The last two seconds, or a little longer on a slow computer that manages fewer looks.
        looks = [...looks, { t: now(), points, open, turn, nod }].filter((s, i, all) => s.t > now() - 2100 || (i >= all.length - 8 && s.t > now() - 5000));
        if (looks.length >= 8 && blinked(looks)) blink = now();
        if (Math.abs(turn) < SIDE && Math.abs(nod) < SIDE) skin.push({ real, paper, screen }); // the skin models only know faces seen from the front
      },
      device: (score) => { device = Math.max(device, score); },
      readings() {
        const last = skin.slice(-14), round = (v) => Math.round(v * 1000) / 1000, mean = (k) => round(last.reduce((t, s) => t + s[k], 0) / (last.length || 1));
        const turned = looks.length < 8 ? 0 : wander(looks) / LIMITS.wander, move = looks.length < 8 ? 0 : Math.max(turned, now() - blink < 4000 ? BLINK : 0);
        if (looks.length >= 8) note(turned);
        return { n: skin.length, real: mean('real'), paper: mean('paper'), screen: mean('screen'), device: device === null ? null : round(device), move: round(move), seconds: round((now() - from) / 1000), lids: round(seen.lids), turn: round(seen.turn), size: seen.size };
      },
    };
  }

  // Is there a phone, screen or print that holds this face? Boxes are [name, score, x1, y1, x2, y2].
  const HELD = new Set(['phone', 'tablet', 'laptop', 'book', 'card', 'paper']), WALL = new Set(['tv', 'frame', 'mirror']);
  function holder(found, { x, y, width, height }) {
    const inside = ([, , x1, y1, x2, y2]) => Math.max(0, Math.min(x2, x + width) - Math.max(x1, x)) * Math.max(0, Math.min(y2, y + height) - Math.max(y1, y)) > 0.75 * width * height;
    const size = ([, , x1, y1, x2, y2]) => (x2 - x1) * (y2 - y1);
    let best = 0;
    for (const b of found) {
      if (!(HELD.has(b[0]) || WALL.has(b[0])) || !inside(b) || size(b) < 1.1 * width * height) continue;
      // Someone standing in front of a television or picture reaches out of its box. A face shown on it does not.
      if (WALL.has(b[0]) && found.some((p) => p[0] === 'person' && p[1] > 0.4 && inside(p) && p[5] > b[5] + height * 0.35)) continue;
      best = Math.max(best, b[1]);
    }
    return best;
  }

  // The square around the face that MiniFASNet was trained on, pushed inside the picture, as n x n BGR.
  function crop({ data, width: W, height: H }, box, scale, n) {
    const s = Math.min((H - 1) / box.height, (W - 1) / box.width, scale), w = box.width * s, h = box.height * s;
    const push = (mid, len, max) => { let a = mid - len / 2, b = mid + len / 2; if (a < 0) { b -= a; a = 0; } if (b > max) { a -= b - max; b = max; } a = Math.max(0, Math.trunc(a)); return [a, Math.trunc(b) - a + 1]; };
    const [x0, cw] = push(box.x + box.width / 2, w, W - 1), [y0, ch] = push(box.y + box.height / 2, h, H - 1);
    const out = new Float32Array(3 * n * n), kx = cw / n, ky = ch / n;
    for (let y = 0; y < n; y++) {
      const fy = Math.min(ch - 1, Math.max(0, (y + 0.5) * ky - 0.5)), ya = Math.floor(fy), yb = Math.min(ch - 1, ya + 1), wy = fy - ya;
      for (let x = 0; x < n; x++) {
        const fx = Math.min(cw - 1, Math.max(0, (x + 0.5) * kx - 0.5)), xa = Math.floor(fx), xb = Math.min(cw - 1, xa + 1), wx = fx - xa;
        const a = ((y0 + ya) * W + x0 + xa) * 4, b = ((y0 + ya) * W + x0 + xb) * 4, c = ((y0 + yb) * W + x0 + xa) * 4, d = ((y0 + yb) * W + x0 + xb) * 4;
        for (let k = 0; k < 3; k++) out[(2 - k) * n * n + y * n + x] = (data[a + k] * (1 - wx) + data[b + k] * wx) * (1 - wy) + (data[c + k] * (1 - wx) + data[d + k] * wx) * wy;
      }
    }
    return out;
  }

  return { LEVELS, LIMITS, WHY, decide, shape, blinked, wander, watch, holder, crop };
})();
