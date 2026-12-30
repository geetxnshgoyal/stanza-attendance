// The code a tablet reads with its camera, as an SVG. Always a QR code of version 6 with error level L: 41 squares wide,
// room for 134 letters. Written after ISO 18004. The same text can be drawn in four patterns. About one code in 200 has
// squares that confuse a reader, but never in all of them, so the page shows them in turn.
globalThis.qr = (text, pattern = 0) => {
  const N = 41, letters = [...new TextEncoder().encode(text)], bits = [], put = (v, n) => { while (n--) bits.push((v >> n) & 1); };
  if (letters.length > 134) throw new Error('Too long for the code.');
  put(4, 4); put(letters.length, 8); letters.forEach((c) => put(c, 8)); put(0, 4);
  const words = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((v, b) => v * 2 + b, 0));
  for (let v = 236; words.length < 136; v ^= 236 ^ 17) words.push(v);

  // Two halves, each with 18 check words (Reed-Solomon), dealt out in turn.
  const exp = [], log = []; for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x = x < 128 ? x * 2 : (x * 2) ^ 0x11d; }
  const mul = (a, b) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
  let factor = [1]; for (let i = 0; i < 18; i++) factor = [...factor, 0].map((v, k) => v ^ mul(factor[k - 1] ?? 0, exp[i]));
  const checks = (half) => { const r = [...half, ...Array(18).fill(0)]; half.forEach((_, i) => { const f = r[i]; factor.forEach((g, k) => { r[i + k] ^= mul(g, f); }); }); return r.slice(68); };
  const halves = [words.slice(0, 68), words.slice(68)], tails = halves.map(checks), deal = ([a, b]) => a.flatMap((v, i) => [v, b[i]]), stream = [...deal(halves), ...deal(tails)];

  // The fixed marks: three corners, one small square, the dotted lines and the format (level L and the pattern).
  const m = Array.from({ length: N }, () => Array(N)), set = (x, y, on) => { if (m[y]?.[x] === undefined && x >= 0 && x < N && y >= 0 && y < N) m[y][x] = on; };
  const rings = (cx, cy, reach, light) => { for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) set(cx + x, cy + y, !light.includes(Math.max(Math.abs(x), Math.abs(y)))); };
  rings(3, 3, 4, [2, 4]); rings(N - 4, 3, 4, [2, 4]); rings(3, N - 4, 4, [2, 4]); rings(34, 34, 2, [1]);
  for (let i = 8; i < N - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  const format = (i) => Boolean(([0x77c4, 0x72f3, 0x7daa, 0x789d][pattern] >> i) & 1);
  for (let i = 0; i < 15; i++) {
    if (i < 6) set(8, i, format(i)); else if (i < 8) set(8, i + 1, format(i)); else if (i === 8) set(7, 8, format(i)); else set(14 - i, 8, format(i));
    if (i < 8) set(N - 1 - i, 8, format(i)); else set(8, N - 15 + i, format(i));
  }
  set(8, N - 8, true);

  // The words run up and down in pairs of columns, and the pattern flips some of the squares.
  const flip = [(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3][pattern];
  let i = 0;
  for (let right = N - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < N; k++) for (const x of [right, right - 1]) {
      const y = (right + 1) & 2 ? k : N - 1 - k;
      if (m[y][x] === undefined) { m[y][x] = Boolean((stream[i >> 3] >> (7 - (i & 7))) & 1) !== (flip(x, y) === 0); i++; }
    }
  }
  const path = m.flatMap((row, y) => row.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N + 8} ${N + 8}" role="img" aria-label="Code for the tablet"><path fill="#fff" d="M0 0h${N + 8}v${N + 8}H0z"/><path shape-rendering="crispEdges" d="${path}"/></svg>`;
};
