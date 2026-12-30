// Reads the face of a student who is being added, from photos or at the camera, in the same steps as the tablet does in Vision.kt.
const Face = (() => {
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.round(w), height: Math.round(h) });
  let loading, tell = () => {}; // tell hears how far the big download is, from 0 to 1

  // The models work in the background, so the page stays smooth.
  function helper(file) {
    let worker, id = 0, heard = 0;
    const waiting = new Map(); // questions it has not answered yet
    const all = (answer) => { for (const done of [...waiting.values()]) done(answer); };
    function hire() {
      worker = new Worker(file);
      worker.onmessage = ({ data }) => { if (data.part === undefined) return waiting.get(data.id)?.(data); heard = Date.now(); tell(data.part); };
      worker.onerror = (e) => all({ error: e.message });
    }
    const put = (question) => new Promise((ok, no) => {
      const me = ++id, from = Date.now();
      // A slow connection may take minutes for the first download, so only silence counts: three minutes without news.
      const late = setInterval(() => { if (Date.now() - Math.max(from, heard) > 180_000) done({ error: 'No answer' }); }, 1000);
      const done = (r) => { clearInterval(late); waiting.delete(me); if (r.error) no(new Error(r.error)); else ok(r); };
      waiting.set(me, done); worker.postMessage({ id: me, ...question });
    });
    return async (question) => {
      if (!worker) hire();
      const mine = worker;
      try { return await put(question); } catch {
        // The graphics chip can reset, for example when the computer sleeps. A new helper gets one more try.
        if (worker === mine) { worker.terminate(); all({ error: 'Stopped' }); hire(); }
        return put(question);
      }
    };
  }
  // A phone or tablet gets the light way. An iPad calls itself a Mac, but only an iPad has a touch screen.
  const ask = helper(matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1 ? '/face-worker.js?small' : '/face-worker.js');
  const load = (say) => {
    if (say) tell = say;
    return (loading ??= Promise.all(['finder', 'mesh', 'who'].map((model) => ask({ model }))).catch((e) => { loading = null; console.error(e); throw new Error('The face reader did not load. Check the internet connection, then try again.'); }));
  };

  async function camera(video, side = 'user') {
    if (!navigator.mediaDevices) throw new Error('This page cannot use the camera. Open it in Chrome or Safari.');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: side }, audio: false });
    } catch (e) {
      throw new Error({
        NotAllowedError: 'The camera is blocked. Click the camera icon in the address bar, choose Allow, then try again.',
        NotFoundError: 'No camera found. Connect one, then try again.',
        NotReadableError: 'Another app is using the camera. Close it, then try again.',
      }[e.name] ?? 'The camera did not start. Check it is connected, then try again.');
    }
    video.srcObject = stream;
    await video.play();
    return stream;
  }

  /** What the camera shows now, as a photo. */
  function snap(video) {
    const c = canvas(video.videoWidth, video.videoHeight); c.getContext('2d').drawImage(video, 0, 0);
    return new Promise((ok) => c.toBlob((b) => ok(new File([b], 'this photo', { type: 'image/jpeg' })), 'image/jpeg', 0.95));
  }

  // Every face in the picture, the biggest first. The finder gets it shrunk to about 320 pixels, as blue, green and red.
  async function faces(source) {
    const f = Math.max(1, Math.round(Math.max(source.width, source.height) / 320)), W = Math.ceil(source.width / f / 32) * 32, H = Math.ceil(source.height / f / 32) * 32;
    const c = canvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); g.fillRect(0, 0, W, H); g.imageSmoothingQuality = 'high'; g.drawImage(source, 0, 0, source.width / f, source.height / f);
    const d = g.getImageData(0, 0, W, H).data, size = W * H, input = new Float32Array(3 * size);
    for (let i = 0; i < size; i++) { input[i] = d[i * 4 + 2]; input[size + i] = d[i * 4 + 1]; input[2 * size + i] = d[i * 4]; }
    const { out } = await ask({ model: 'finder', input, dims: [1, 3, H, W] }), found = [];
    for (const s of [8, 16, 32]) {
      const cls = out[`cls_${s}`], obj = out[`obj_${s}`], b = out[`bbox_${s}`], k = out[`kps_${s}`], z = s * f, wide = W / s, one = (v) => Math.min(1, Math.max(0, v));
      for (let i = 0; i < cls.length; i++) {
        const score = Math.sqrt(one(cls[i]) * one(obj[i])); if (score <= 0.6) continue;
        const col = i % wide, row = Math.floor(i / wide), width = Math.exp(b[i * 4 + 2]) * z, height = Math.exp(b[i * 4 + 3]) * z;
        found.push({ score, box: { x: (col + b[i * 4]) * z - width / 2, y: (row + b[i * 4 + 1]) * z - height / 2, width, height }, eyes: [0, 1, 2, 3].map((n) => (k[i * 10 + n] + (n % 2 ? row : col)) * z) });
      }
    }
    const keep = []; for (const x of found.sort((a, b) => b.score - a.score)) if (keep.every((y) => overlap(x.box, y.box) < 0.3)) keep.push(x);
    return keep.sort((a, b) => area(b) - area(a));
  }
  const area = ({ box }) => box.width * box.height;
  const overlap = (a, b) => { const i = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)); return i / (a.width * a.height + b.width * b.height - i); };

  // 468 points on the face, read from an upright cut-out.
  const cut = canvas(192, 192);
  async function points(source, { box, eyes }) {
    const g = cut.getContext('2d', { willReadFrequently: true }), n = 192, side = Math.max(box.width, box.height) * 1.5, tilt = Math.atan2(eyes[3] - eyes[1], eyes[2] - eyes[0]), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillRect(0, 0, n, n); g.imageSmoothingQuality = 'high';
    g.translate(n / 2, n / 2); g.scale(n / side, n / side); g.rotate(-tilt); g.translate(-cx, -cy); g.drawImage(source, 0, 0);
    const p = g.getImageData(0, 0, n, n).data, input = new Float32Array(3 * n * n); for (let i = 0; i < n * n; i++) for (let c = 0; c < 3; c++) input[i * 3 + c] = p[i * 4 + c] / 255;
    const d = Object.values((await ask({ model: 'mesh', input, dims: [1, n, n, 3] })).out).find((v) => v.length === 1404), cos = Math.cos(tilt) * side / n, sin = Math.sin(tilt) * side / n;
    return (i) => { const x = d[i * 3] - n / 2, y = d[i * 3 + 1] - n / 2; return { x: cx + cos * x - sin * y, y: cy + sin * x + cos * y }; };
  }
  // Where the nose is between the cheeks and between forehead and chin: 0 and 0 is straight ahead.
  function pose(p) {
    const part = (a, b) => ((p(1).x - a.x) * (b.x - a.x) + (p(1).y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    return { turn: part(p(234), p(454)) - 0.5, nod: part(p(10), p(152)) - 0.55 };
  }
  // Only a straight face is good enough to save.
  const straight = ({ turn, nod }) => Math.abs(turn) < 0.2 && Math.abs(nod) < 0.2;
  function brightness(source, { x, y, width, height }) {
    const d = source.getContext('2d').getImageData(Math.max(0, x), Math.max(0, y), Math.max(1, width), Math.max(1, height)).data;
    let t = 0, n = 0;
    for (let i = 0; i < d.length; i += 64) { t += 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; n++; }
    return t / n;
  }

  // 512 numbers that say whose face it is. The model expects the eyes, nose and mouth at fixed places in a
  // 112 pixel picture. Only the direction of the numbers counts, so their length is always 1.
  const PLACES = [[38.29, 51.7], [73.53, 51.5], [56.03, 71.74], [41.55, 92.37], [70.73, 92.2]], front = canvas(112, 112);
  async function describe(source, p) {
    const at = (i) => [p(i).x, p(i).y], mid = (i, j) => [(p(i).x + p(j).x) / 2, (p(i).y + p(j).y) / 2], centre = (l, k) => l.reduce((t, q) => t + q[k], 0) / 5;
    const from = [mid(33, 133), mid(362, 263), at(1), at(61), at(291)], x = centre(from, 0), y = centre(from, 1), u = centre(PLACES, 0), v = centre(PLACES, 1);
    let a = 0, b = 0, n = 0; // the turn and size that bring the five points closest to their places
    from.forEach((q, i) => { const X = q[0] - x, Y = q[1] - y, U = PLACES[i][0] - u, V = PLACES[i][1] - v; a += X * U + Y * V; b += X * V - Y * U; n += X * X + Y * Y; });
    a /= n; b /= n;
    const g = front.getContext('2d', { willReadFrequently: true }), size = 112 * 112, input = new Float32Array(3 * size);
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillRect(0, 0, 112, 112); g.imageSmoothingQuality = 'high';
    g.setTransform(a, b, -b, a, u - a * x + b * y, v - b * x - a * y); g.drawImage(source, 0, 0);
    const d = g.getImageData(0, 0, 112, 112).data;
    for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) input[c * size + i] = d[i * 4 + c] / 127.5 - 1;
    return unit(Array.from((await ask({ model: 'who', input, dims: [1, 3, 112, 112] })).out.output));
  }
  // Two photos closer than this show the same person. Measured: 9 of 826,275 pairs of different people are closer.
  const SAME = 1.1;

  // Reads one uploaded photo: a small picture for the list, and what is needed to recognise the person.
  async function upload(file) {
    let image;
    try { image = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error(`${file.name} cannot be opened. Use a JPG or PNG photo.`); }
    const k = Math.min(1, 1280 / Math.max(image.width, image.height)), source = canvas(image.width * k, image.height * k);
    source.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, source.width, source.height);
    const found = await faces(source);
    if (!found.length) throw new Error(`No face found in ${file.name}. Use a clear photo taken from the front.`);
    if (found[1] && area(found[1]) > area(found[0]) * 0.2) throw new Error(`More than one face in ${file.name}. Use a photo of this student alone.`);
    const box = found[0].box;
    if (brightness(source, box) < 38) throw new Error(`It is too dark in ${file.name}. Face a light.`);
    // Measured: a face shrunk to 45 pixels moves at most 0.43 from itself, and no two of 67 students are closer than 1.07.
    if (box.width < 45) throw new Error(`The face in ${file.name} is too small. Use a closer photo.`);
    const p = await points(source, found[0]);
    if (!straight(pose(p))) throw new Error(`The face in ${file.name} is turned to the side. Use a photo taken from the front.`);
    const shots = [await describe(source, p)];
    // The camera never sees exactly the same picture, so also learn it mirrored and slightly tilted.
    for (const [flip, tilt] of [[-1, 0], [1, 0.07]]) {
      const copy = canvas(source.width, source.height), g = copy.getContext('2d', { willReadFrequently: true });
      g.translate(copy.width / 2, copy.height / 2); g.scale(flip, 1); g.rotate(tilt); g.drawImage(source, -copy.width / 2, -copy.height / 2);
      const again = (await faces(copy))[0];
      if (again) { const d = await describe(copy, await points(copy, again)); if (distance(d, shots[0]) < SAME) shots.push(d); }
    }
    return { shots, photo: photo(source, box) };
  }

  // Square picture of the face for the student list.
  function photo(source, box) {
    const c = canvas(320, 320), g = c.getContext('2d'), side = Math.max(box.width, box.height) * 1.7;
    g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 320); g.imageSmoothingQuality = 'high';
    g.drawImage(source, box.x + box.width / 2 - side / 2, box.y + box.height / 2 - side / 2, side, side, 0, 0, 320, 320);
    return c.toDataURL('image/jpeg', 0.85);
  }

  const distance = (a, b) => Math.sqrt(a.reduce((t, v, i) => t + (v - b[i]) ** 2, 0));
  const unit = (d) => { const n = Math.hypot(...d); return d.map((v) => Math.round((v / n) * 1e6) / 1e6); };
  return { SAME, load, camera, snap, upload, distance };
})();
