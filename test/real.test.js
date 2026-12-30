import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/real.js';

const good = { n: 16, real: 0.95, paper: 0.02, screen: 0.03, device: 0, move: 1.2, seconds: 1.5 };
const says = (change, level) => { const v = Real.decide({ ...good, ...change }, level); return v.reason ? `${v.state} ${v.reason}` : v.state; };

test('a real person passes once there are enough pictures and some natural movement', () => {
  assert.equal(says({}), 'real');
  assert.equal(says({ n: 5 }), 'look');
  assert.equal(says({ move: 0.9 }), 'look');
});

test('a phone, screen or print around the face is refused however real the face looks', () => {
  assert.equal(says({ device: 0.6 }), 'fake screen');
});

test('nobody passes before the phone detector has looked', () => {
  assert.equal(says({ device: null }), 'look');
  assert.equal(says({ device: undefined }), 'look');
});

test('screen and paper texture is refused', () => {
  assert.equal(says({ real: 0.05, screen: 0.9 }), 'fake screen');
  assert.equal(says({ real: 0.05, screen: 0.1, paper: 0.85 }), 'fake photo');
  assert.equal(says({ real: 0.4, screen: 0.5 }), 'fake screen');
  assert.equal(says({ real: 0.4, n: 9 }), 'look'); // not sure yet
});

test('a photo that fools the texture models still needs to move like a head', () => {
  assert.equal(says({ real: 1, move: 0.6 }), 'look');
  assert.equal(says({ real: 1, move: 0 }), 'look');
});

test('less certain skin needs more movement, strict needs surer skin, off lets everyone through', () => {
  assert.equal(says({ real: 0.6, move: 1.2 }), 'look');
  assert.equal(says({ real: 0.6, move: 1.5 }), 'real'); // a blink
  assert.equal(says({ real: 0.6, move: 3 }, 'strict'), 'look');
  assert.equal(says({ real: 0.02, device: 0.9, move: 0 }, 'off'), 'real');
});

test('broken or missing readings never pass', () => {
  for (const r of [undefined, null, {}, { n: 'x' }, { ...good, real: NaN }, { ...good, real: '1' }, { ...good, move: Infinity, real: undefined }]) assert.notEqual(Real.decide(r).state, 'real');
});

// A face made of 3D points. nod and turn move it in 3D, then a camera sees it from the front.
const rand = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const mesh = (() => { const r = rand(7); return Array.from({ length: 468 }, () => { const a = r() * 6.28, d = Math.sqrt(r()); return [Math.cos(a) * d * 70, Math.sin(a) * d * 90, 45 * (1 - d * d)]; }); })();
for (const [i, x, y, z] of [[33, -45, -20, 20], [133, -18, -20, 28], [362, 18, -20, 28], [263, 45, -20, 20], [1, 0, 15, 60], [234, -72, 0, -40], [454, 72, 0, -40]]) mesh[i] = [x, y, z];
// photo: the same face printed on a flat sheet. Things nearer to the camera look bigger, as with a real one.
const seen = ({ i: n = 0, turn = 0, nod = 0, shift = 0, eyes = [1, 1], photo = false, noise = 0.12, r }) => ({ t: n * 80, turn, nod, open: eyes.map((e) => 0.25 * e * (1 + (r() - 0.5) * 0.1)), points: Real.shape((i) => {
  let [x, y, z] = mesh[i];
  if (photo) z = 0;
  const X = x * Math.cos(turn) + z * Math.sin(turn), Z = -x * Math.sin(turn) + z * Math.cos(turn);
  const Y = y * Math.cos(nod) - Z * Math.sin(nod), near = 1 / (1 - (y * Math.sin(nod) + Z * Math.cos(nod)) / 900);
  return { x: 300 + shift + 1.5 * X * near + (r() - 0.5) * noise * 2, y: 300 + 1.5 * Y * near + (r() - 0.5) * noise * 2 };
}) });
const moved = (looks) => (Real.blinked(looks) ? 1.5 : Real.wander(looks) / Real.LIMITS.wander);
const run = (n, pose) => Array.from({ length: n }, (_, i) => seen({ i, ...pose(i) }));

test('a photo tilted and turned by hand does not count as natural movement', () => {
  for (let k = 1; k <= 12; k++) {
    const r = rand(k * 991), sink = (i) => 1 - 0.4 * Math.max(0, Math.sin(i * 0.25)); // eyes look narrower while it is tilted away
    const m = moved(run(26, (i) => ({ r, photo: true, turn: 0.35 * Math.sin(k + i * 0.3), nod: 0.3 * Math.sin(2 * k + i * 0.25), eyes: [sink(i), sink(i)] })));
    assert.ok(m < 0.7, `${m} in run ${k}`);
  }
});

test('the same movement by a real head does', () => {
  const r = rand(5);
  assert.ok(moved(run(26, (i) => ({ r, turn: 0.35 * Math.sin(i * 0.3) }))) > 0.7);
  assert.ok(moved(run(26, (i) => ({ r, nod: 0.35 * Math.sin(i * 0.3) }))) > 0.7);
});

test('a blink is enough for someone who stands still, a wink or a squint is not', () => {
  const r = rand(5), still = (eyes) => moved(run(26, (i) => ({ r, eyes: eyes(i) })));
  assert.ok(still((i) => (i === 12 ? [0.5, 0.5] : i === 13 ? [0.6, 0.7] : [1, 1])) > 1);
  assert.ok(still((i) => (i === 12 ? [0.4, 1] : [1, 1])) < 0.5);
  assert.ok(still((i) => (i > 12 ? [0.6, 0.6] : [1, 1])) < 0.5); // shut and not open again
  assert.ok(still(() => [1, 1]) < 0.3);
});

test('somebody who sits still may blink slowly or only halfway', () => {
  const r = rand(11), blinks = (lids, more = {}) => Real.blinked(run(26, (i) => ({ r, eyes: [lids(i), lids(i)], ...(more instanceof Function ? more(i) : more) })));
  const half = (i) => [0.9, 0.76, 0.86][i - 11] ?? 1, slow = (i) => (i >= 10 && i <= 15 ? 0.6 : 1);
  assert.ok(blinks(half)); assert.ok(blinks(slow));
  assert.ok(!blinks(half, { turn: 0.3 })); // looks aside
  for (const lids of [half, slow]) assert.ok(!blinks(lids, (i) => ({ shift: i * 12 }))); // moves about
  assert.ok(!blinks((i) => (i > 10 ? 0.76 : 1))); // squints and stays that way
  assert.ok(!blinks((i) => (i % 3 ? 1 : 0.8))); // the reading trembles
});

test('eyes that are nearly shut all the time cannot blink', () => {
  const r = rand(12);
  assert.ok(!Real.blinked(run(26, (i) => ({ r, eyes: i === 12 ? [0.1, 0.1] : [0.3, 0.3] }))));
  assert.ok(Real.blinked(run(26, (i) => ({ r, eyes: i === 12 ? [0.2, 0.2] : [0.6, 0.6] })))); // narrow eyes can
});

test('a jerk that blurs the eyes for a moment is not a blink', () => {
  const r = rand(5), shut = (jerk) => moved(run(26, (i) => ({ r, shift: i < 12 ? 0 : jerk, eyes: i === 12 ? [0.5, 0.5] : [1, 1] })));
  assert.ok(shut(60) < 0.5);
  assert.ok(shut(8) > 1); // a little sway is fine
});

test('the phone has to be around the face, and a television behind someone is fine', () => {
  const face = { x: 500, y: 200, width: 200, height: 260 };
  assert.equal(Real.holder([['phone', 0.8, 440, 100, 780, 600]], face), 0.8);
  assert.equal(Real.holder([['phone', 0.8, 900, 300, 1000, 480]], face), 0); // in a hand beside the face
  assert.equal(Real.holder([['tv', 0.9, 200, 50, 1100, 600], ['person', 0.9, 350, 150, 850, 719]], face), 0);
  assert.equal(Real.holder([['tv', 0.9, 200, 50, 1100, 600], ['person', 0.9, 350, 150, 850, 600]], face), 0.9);
  assert.equal(Real.holder([], face), 0);
});

test('readings of one person add up over time', () => {
  let t = 0; const r = rand(3), w = Real.watch(() => t), add = (n, look, skin = 0.9) => { for (let i = 0; i < n; i++) { t += 80; w.add({ real: skin, paper: 0.05, screen: 0.05, turn: 0, ...seen({ r, ...look(i) }) }); } };
  assert.equal(w.readings().device, null);
  add(7, () => ({}));
  assert.equal(w.readings().move, 0); // too few looks to tell
  add(13, (i) => ({ eyes: i === 5 ? [0.4, 0.5] : [1, 1] }));
  w.device(0); w.device(0.2); w.device(0.1);
  const got = w.readings();
  assert.deepEqual([got.n, got.real, got.device, got.move, got.seconds], [20, 0.9, 0.2, 1.5, 1.6]);
  assert.equal(Real.decide(got).state, 'real');
  add(30, () => ({})); assert.equal(w.readings().move, 1.5); // the blink still counts a little later
  add(40, () => ({})); assert.ok(w.readings().move < 0.5);
});

test('a slow computer still tells a blink and a turning head from a photo', () => {
  const slow = (ms, look) => { let t = 0, best = 0; const r = rand(6), w = Real.watch(() => t); for (let i = 0; i < 12; i++) { t += ms; w.add({ real: 1, paper: 0, screen: 0, turn: 0, ...seen({ r, ...look(i) }) }); best = Math.max(best, w.readings().move); } return best; };
  assert.equal(slow(250, (i) => ({ eyes: i === 8 ? [0.4, 0.4] : [1, 1] })), 1.5);
  assert.ok(slow(330, (i) => ({ turn: 0.4 * Math.sin(i * 0.5) })) > 1);
  assert.ok(slow(330, (i) => ({ photo: true, turn: 0.4 * Math.sin(i * 0.7), nod: 0.3 * Math.sin(i * 0.9) })) < 0.5);
});

test('skin is only judged on a face seen from the front', () => {
  let t = 0; const r = rand(4), w = Real.watch(() => t);
  for (let i = 0; i < 20; i++) { t += 80; const side = i % 2; w.add({ ...seen({ r }), real: side ? 0 : 1, paper: 0, screen: side, turn: side ? 0.6 : 0.05 }); }
  assert.deepEqual([w.readings().n, w.readings().real], [10, 1]);
});
