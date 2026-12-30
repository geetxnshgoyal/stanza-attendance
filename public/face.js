// Camera and face reading, shared by every screen. Loads after face-api.js, ort.wasm.min.js and real.js.
const Face = (() => {
  const tf = faceapi.tf, opts = () => new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45, maxResults: 5 });
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.round(w), height: Math.round(h) });
  let loading, mesh, iris, skin;

  // The two heavy models work in the background, so the camera picture stays smooth.
  function helper(file) {
    let worker, id = 0;
    const waiting = new Map(); // questions it has not answered yet
    const all = (answer) => { for (const done of [...waiting.values()]) done(answer); };
    function hire() {
      worker = new Worker(file);
      worker.onmessage = ({ data }) => waiting.get(data.id)?.(data);
      worker.onerror = (e) => all({ error: e.message });
    }
    const ask = (question) => new Promise((ok, no) => {
      const me = ++id, late = setTimeout(() => done({ error: 'No answer' }), 30_000);
      const done = (r) => { clearTimeout(late); waiting.delete(me); if (r.error) no(new Error(r.error)); else ok(r); };
      waiting.set(me, done); worker.postMessage({ id: me, ...question });
    });
    return async (question) => {
      if (!worker) hire();
      const mine = worker;
      try { return await ask(question); } catch {
        // The graphics chip can reset, for example when the computer sleeps. A new helper gets one more try.
        if (worker === mine) { worker.terminate(); all({ error: 'Stopped' }); hire(); }
        return ask(question);
      }
    };
  }
  const spot = helper('/device-worker.js'), read = helper('/face-worker.js');

  const load = () => (loading ??= (async () => {
    // setBackend reports failure by returning false, not by throwing.
    if (!(await tf.setBackend('webgl').catch(() => false))) await tf.setBackend('cpu');
    await tf.ready();
    ort.env.wasm.wasmPaths = '/vendor/onnxruntime/';
    ort.env.wasm.numThreads = 1;
    const open = (name) => ort.InferenceSession.create(`/real-models/${name}.onnx`, { executionProviders: ['wasm'] });
    // First use of each model is slow, so do it here and not on the first person's scan.
    const blank = canvas(160, 160);
    blank.getContext('2d').fillRect(0, 0, 160, 160);
    const box = { x: 40, y: 40, width: 80, height: 80 }, outline = Array.from({ length: 68 }, (_, i) => ({ x: 60 + i, y: 80 }));
    await Promise.all([
      devices(blank),
      ...['ssdMobilenetv1', 'faceLandmark68Net'].map((n) => faceapi.nets[n].loadFromUri('/models')),
      read({ input: new Float32Array(3 * 112 * 112) }),
      tf.loadGraphModel('/real-models/facemesh.json').then((m) => { mesh = m; }),
      tf.loadGraphModel('/real-models/iris.json').then((m) => { iris = m; }),
      Promise.all([open('fasnet_v2'), open('fasnet_v1se')]).then((s) => { skin = [[s[0], 2.7], [s[1], 4]]; }),
    ]);
    await faceapi.detectAllFaces(blank, opts());
    await faceapi.nets.faceLandmark68Net.detectLandmarks(blank);
    await eyes(blank, await points(blank, box, outline));
    await texture(blank, box);
  })().catch((e) => { loading = null; console.error(e); throw new Error('Face recognition did not load. Reload this page to try again.'); }));

  async function camera(video) {
    if (!navigator.mediaDevices) throw new Error(`This page cannot use the camera. Open http://localhost:${location.port} in Chrome or Safari.`);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false });
    } catch (e) {
      throw new Error({
        NotAllowedError: /Electron/.test(navigator.userAgent)
          ? `This window cannot use the camera. Open http://localhost:${location.port} in Chrome or Safari.`
          : 'The camera is blocked. Click the camera icon in the address bar, choose Allow, then try again.',
        NotFoundError: 'No camera found. Connect one, then try again.',
        NotReadableError: 'Another app is using the camera. Close it, then try again.',
      }[e.name] ?? 'The camera did not start. Check it is connected, then try again.');
    }
    // Software cameras can play any video file as if it were live.
    if (/\bOBS\b|virtual|manycam|snap camera|xsplit|splitcam|camtwist|youcam/i.test(stream.getVideoTracks()[0].label)) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('This is a software camera, not a real one. Choose the real camera in the browser, then try again.');
    }
    video.srcObject = stream;
    await video.play();
    return stream;
  }

  // Freezes the camera so every check sees the same picture.
  const still = canvas(1, 1), pen = still.getContext('2d', { willReadFrequently: true });
  function freeze(video) {
    if (still.width !== video.videoWidth || still.height !== video.videoHeight) Object.assign(still, { width: video.videoWidth, height: video.videoHeight });
    pen.drawImage(video, 0, 0);
    return still;
  }

  // Skin, paper or screen? The average of two models that see the face and some of what is around it.
  async function texture(source, box) {
    const all = source.getContext('2d').getImageData(0, 0, source.width, source.height), sum = [0, 0, 0];
    for (const [model, scale] of skin) {
      const out = await model.run({ [model.inputNames[0]]: new ort.Tensor('float32', Real.crop(all, box, scale, 80), [1, 3, 80, 80]) });
      const v = Array.from(out[model.outputNames[0]].data), top = Math.max(...v), e = v.map((x) => Math.exp(x - top)), t = e[0] + e[1] + e[2];
      e.forEach((x, i) => { sum[i] += x / t / skin.length; });
    }
    return { paper: sum[0], real: sum[1], screen: sum[2] };
  }

  // Phones, screens and prints in the picture, as [name, score, x1, y1, x2, y2] in its pixels.
  const small = canvas(640, 640);
  async function devices(source) {
    const g = small.getContext('2d', { willReadFrequently: true }), W = source.width, H = source.height;
    g.drawImage(source, 0, 0, 640, 640);
    const { found } = await spot({ pixels: g.getImageData(0, 0, 640, 640).data });
    return found.map(([n, s, a, b, c, d]) => [n, s, a * W, b * H, c * W, d * H]);
  }

  // 468 points on the face, read from an upright cut-out placed with the coarse 68 point outline.
  const cut = canvas(192, 192);
  async function points(source, box, outline) {
    const g = cut.getContext('2d'), n = 192, mid = (a, b) => { const q = outline.slice(a, b + 1); return { x: q.reduce((t, k) => t + k.x, 0) / q.length, y: q.reduce((t, k) => t + k.y, 0) / q.length }; };
    const l = mid(36, 41), r = mid(42, 47), xs = outline.map((q) => q.x), ys = outline.map((q) => q.y), side = Math.max(box.width, box.height) * 1.5, tilt = Math.atan2(r.y - l.y, r.x - l.x);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2 - box.height * 0.08;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, n, n);
    g.translate(n / 2, n / 2); g.scale(n / side, n / side); g.rotate(-tilt); g.translate(-cx, -cy);
    g.drawImage(source, 0, 0);
    const out = tf.tidy(() => mesh.execute(tf.browser.fromPixels(cut).toFloat().div(255).expandDims(0)).find((t) => t.shape[1] === 1404)), d = await out.data();
    out.dispose();
    const cos = Math.cos(tilt) * side / n, sin = Math.sin(tilt) * side / n;
    return (i) => { const x = d[i * 3] - n / 2, y = d[i * 3 + 1] - n / 2; return { x: cx + cos * x - sin * y, y: cy + sin * x + cos * y }; };
  }
  // How open each eye is, from a close-up of both. This model sees a blink far better than the mesh does.
  const pair = canvas(128, 64);
  async function eyes(source, p) {
    const g = pair.getContext('2d');
    g.fillRect(0, 0, 128, 64);
    [[33, 133, -1], [362, 263, 1]].forEach(([a, b, flip], k) => { // it only knows left eyes, so the right one is mirrored
      const l = p(a), r = p(b), size = 64 / 2.3 / Math.hypot(r.x - l.x, r.y - l.y);
      g.save(); g.beginPath(); g.rect(k * 64, 0, 64, 64); g.clip();
      g.translate(k * 64 + 32, 32); g.scale(flip * size, size); g.rotate(-Math.atan2(r.y - l.y, r.x - l.x)); g.translate(-(l.x + r.x) / 2, -(l.y + r.y) / 2);
      g.drawImage(source, 0, 0); g.restore();
    });
    const out = tf.tidy(() => { const t = tf.browser.fromPixels(pair).toFloat().div(255); return iris.execute(tf.stack([t.slice([0, 0], [64, 64]), t.slice([0, 64], [64, 64])])); }), d = await out.data();
    out.dispose();
    return [0, 228].map((o) => { // points 0 to 8 are the lower lid from corner to corner, 9 to 15 the upper lid between them
      const gap = (i, j) => Math.hypot(d[o + i * 3] - d[o + j * 3], d[o + i * 3 + 1] - d[o + j * 3 + 1]);
      return [1, 2, 3, 4, 5, 6, 7].reduce((t, i) => t + gap(i, i + 8), 0) / 7 / gap(0, 8);
    });
  }
  // Where the nose is between the cheeks and between forehead and chin: 0 and 0 is straight ahead.
  function pose(p) {
    const part = (a, b) => ((p(1).x - a.x) * (b.x - a.x) + (p(1).y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    return { turn: part(p(234), p(454)) - 0.5, nod: part(p(10), p(152)) - 0.55 };
  }
  // A straight face is good enough to save. A clear one is turned further, but still shows who it is.
  const straight = ({ turn, nod }) => Math.abs(turn) < 0.2 && Math.abs(nod) < 0.2;
  const clear = ({ turn, nod }) => Math.abs(turn) < 0.5 && Math.abs(nod) < 0.5;
  function brightness(source, { x, y, width, height }) {
    const d = source.getContext('2d').getImageData(Math.max(0, x), Math.max(0, y), Math.max(1, width), Math.max(1, height)).data;
    let t = 0, n = 0;
    for (let i = 0; i < d.length; i += 64) { t += 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; n++; }
    return t / n;
  }

  const area = (f) => f.detection.box.width * f.detection.box.height;
  const faces = async (source) => (await faceapi.detectAllFaces(source, opts()).withFaceLandmarks()).sort((a, b) => area(b) - area(a));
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
    return unit(Array.from((await read({ input })).numbers));
  }
  // The same from the recogniser used before, for students whose face was saved with it. The two cannot be compared.
  let before;
  async function describeOld(source, face) {
    await (before ??= faceapi.nets.faceRecognitionNet.loadFromUri('/models'));
    const [cut] = await faceapi.extractFaces(source, [face.landmarks.align(null, { useDlibAlignment: true })]);
    return Array.from(await faceapi.computeFaceDescriptor(cut), round);
  }

  // One look at the camera. ask(pose) decides whether to also read whose face it is, which takes the longest.
  // old: read it for the recogniser used before, too.
  async function look(video, ask = () => true, old = false) {
    const source = freeze(video), found = await faces(source);
    if (!found.length) return { state: 'none' };
    const f = found[0], box = f.detection.box;
    if (found[1] && area(found[1]) > area(f) * 0.5) return { state: 'many', box };
    if (box.width < source.width * 0.08 || box.width < 64) return { state: 'far', box };
    if (brightness(source, box) < 38) return { state: 'dark', box };
    const p = await points(source, box, f.landmarks.positions), side = pose(p), whose = () => describe(source, p), now = ask(side);
    const [open, skinned, descriptor, dated] = await Promise.all([eyes(source, p), texture(source, box), now ? whose() : null, now && old ? describeOld(source, f) : null]);
    return { state: 'face', box, source, ...side, points: Real.shape(p), open, ...skinned, descriptor, old: dated, whose };
  }

  // Two looks closer than this show the same person. Measured: 9 of 826,275 pairs of different people are closer.
  // A turned face looks less like itself, so it gets a little more: 0 of 51,847 pairs of different people are closer.
  const SAME = 1.1, TURNED = 1.2;
  const HINTS = { many: 'One person at a time, please', far: 'Come a little closer', dark: 'Too dark to see your face. Face a light.' };
  // Watches one person until the check is sure, then says who they are. Nobody has to do anything.
  // want: how many looks have to show the same person. facing: only straight ones count, for a face that will be saved.
  // Resolves to null when stop() says so.
  async function person(video, { level, want = 3, facing = false, patience = 25, old = false, stop = () => false, say = () => {}, progress = () => {}, onFrame = () => {} }) {
    let watch, seen, shots, olds, best, odd, busy, slow = false, last = performance.now(), since = 0;
    const restart = () => { watch = null; seen = []; shots = []; olds = []; best = null; odd = 0; progress(0); };
    restart();
    for (;;) {
      // The first straight face says who this is, and only from then on does anything count. A look now and then has
      // to show the same person, however the head is turned. Otherwise a photo could take over from a real face.
      const had = () => (facing ? shots : seen).length;
      const ask = !seen.length ? straight : odd || since >= (slow ? 16 : 4) ? clear : had() < want ? (facing ? straight : clear) : () => false;
      const from = performance.now(), f = await look(video, ask, old), now = performance.now();
      if (f.descriptor) slow = now - from > 250; // without a graphics chip it takes half a second to read whose face it is
      onFrame(f);
      if (stop(f)) return null;
      if (f.state !== 'face') {
        if (f.state !== 'none') { restart(); say(HINTS[f.state]); } else if (now - last > 700) { restart(); say(now - last > 5000 ? 'No face found. Move closer and face a light.' : 'Look at the camera'); }
        await wait(60);
        continue;
      }
      last = now; since++;
      const compare = () => {
        since = 0;
        odd = seen.length && Math.min(...seen.map((s) => distance(s, f.descriptor))) > (straight(f) ? SAME : TURNED) ? odd + 1 : 0;
        if (odd > 1) restart(); // someone else stepped in
        if (odd || (!seen.length && !straight(f))) return;
        if (seen.length < 8) seen.push(f.descriptor);
        if (straight(f) && shots.length < 6) { shots.push(f.descriptor); if (f.old) olds.push(f.old); }
      };
      if (f.descriptor) compare();
      if (!seen.length) { say('Look straight at the camera'); await wait(15); continue; }
      watch ??= Real.watch();
      watch.add(f);
      const looks = Math.min(...f.open) - Math.abs(f.turn) - Math.abs(f.nod); // eyes open, facing the camera
      if (straight(f) && (!best || looks > best.looks + 0.02)) best = { looks, photo: photo(f.source, f.box) };
      if (!busy) {
        const mine = watch;
        busy = devices(f.source).then((found) => { mine.device(Real.holder(found, f.box)); }).finally(() => { busy = null; });
        busy.catch(() => {});
      }
      const readings = watch.readings(), v = Real.decide(readings, level);
      say(!straight(f) ? 'Look straight at the camera' : readings.seconds > 4 ? 'Just a moment. Move and blink as usual.' : 'Checking. Just look at the camera.');
      progress(Math.min(0.95, readings.n / 24 + Math.min(1, readings.move) / 3 + Math.min(1, had() / want) / 3));
      // The face that passes must be the face in the shots, so this very look is compared with them too.
      const enough = () => v.state === 'real' && clear(f) && best && had() >= want && !odd;
      if (enough() && !f.descriptor) { f.descriptor = await f.whose(); compare(); }
      const verdict = v.state === 'fake' ? v.reason : enough() ? 'real' : readings.seconds > patience ? 'unsure' : null;
      if (verdict) { progress(verdict === 'real' ? 1 : 0); return { verdict, readings, shots, descriptor: unit(mean(shots.length ? shots : seen)), old: olds.length ? mean(olds) : null, photo: best?.photo, box: f.box }; }
      await wait(15);
    }
  }

  // Reads one uploaded photo: a small picture for the list, and what is needed to recognise the person.
  async function upload(file, old = false) {
    let image;
    try { image = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error(`${file.name} cannot be opened. Use a JPG or PNG photo.`); }
    const k = Math.min(1, 1280 / Math.max(image.width, image.height)), source = canvas(image.width * k, image.height * k);
    source.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, source.width, source.height);
    const found = await faces(source);
    if (!found.length) throw new Error(`No face found in ${file.name}. Use a clear photo taken from the front.`);
    if (found[1] && area(found[1]) > area(found[0]) * 0.2) throw new Error(`${file.name} shows more than one face. Use a photo of this student alone.`);
    const f = found[0], box = f.detection.box;
    if (box.width < 80) throw new Error(`The face in ${file.name} is too small. Use a closer photo.`);
    const p = await points(source, box, f.landmarks.positions);
    if (!straight(pose(p))) throw new Error(`The face in ${file.name} is turned to the side. Use a photo taken from the front.`);
    const shots = [await describe(source, p)];
    // The camera never sees exactly the same picture, so also learn it mirrored and slightly tilted.
    for (const [flip, tilt] of [[-1, 0], [1, 0.07]]) {
      const copy = canvas(source.width, source.height), g = copy.getContext('2d', { willReadFrequently: true });
      g.translate(copy.width / 2, copy.height / 2); g.scale(flip, 1); g.rotate(tilt); g.drawImage(source, -copy.width / 2, -copy.height / 2);
      const again = (await faces(copy))[0];
      if (again) { const d = await describe(copy, await points(copy, again.detection.box, again.landmarks.positions)); if (distance(d, shots[0]) < SAME) shots.push(d); }
    }
    return { shots, old: old ? await describeOld(source, f) : null, photo: photo(source, box) };
  }

  // Square picture of the face for the student list.
  function photo(source, box) {
    const c = canvas(320, 320), g = c.getContext('2d'), side = Math.max(box.width, box.height) * 1.7;
    g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 320); g.imageSmoothingQuality = 'high';
    g.drawImage(source, box.x + box.width / 2 - side / 2, box.y + box.height / 2 - side / 2, side, side, 0, 0, 320, 320);
    return c.toDataURL('image/jpeg', 0.85);
  }

  const distance = (a, b) => Math.sqrt(a.reduce((t, v, i) => t + (v - b[i]) ** 2, 0));
  const round = (v) => Math.round(v * 1e6) / 1e6;
  const unit = (d) => { const n = Math.hypot(...d); return d.map((v) => round(v / n)); };
  const mean = (list) => list[0].map((_, i) => list.reduce((t, d) => t + d[i], 0) / list.length);
  return { SAME, load, camera, look, person, upload, distance, mean };
})();

// What every camera view shows: the message and the frame that follows the face.
const Stage = (() => {
  const $ = (id) => document.getElementById(id);
  function say(text, tone = '') {
    if ($('prompt').textContent !== text) $('prompt').textContent = text;
    $('view').dataset.tone = tone;
  }
  // The picture is mirrored and cropped to fill, so map the face box the same way.
  function follow(box) {
    const el = $('frame'), video = $('video'), W = $('cam').clientWidth, H = $('cam').clientHeight, vw = video.videoWidth, vh = video.videoHeight;
    el.classList.toggle('on', Boolean(box));
    if (!box) return el.removeAttribute('style');
    const k = Math.max(W / vw, H / vh);
    Object.assign(el.style, { width: `${box.width * k * 1.2}px`, height: `${box.height * k * 1.2}px`, left: `${W / 2 - (box.x + box.width / 2 - vw / 2) * k}px`, top: `${H / 2 + (box.y + box.height / 2 - vh / 2) * k}px` });
  }
  const progress = (part) => $('view').style.setProperty('--done', part);
  // Registers whoever stands at the camera: several readings of the face and the best picture.
  async function capture(level, old) {
    for (let tries = 0; tries < 2; tries++) {
      const p = await Face.person($('video'), { level, old, want: 5, facing: true, say: (t) => say(t, 'busy'), progress, onFrame: (f) => follow(f.box) });
      if (p.verdict === 'real') return { descriptors: p.shots, old: p.old, photo: p.photo, readings: p.readings };
      progress(0); say(Real.WHY[p.verdict], 'bad');
      await wait(3500);
    }
    throw new Error('Could not confirm a real face. Stand in good light, look at the camera and try again.');
  }
  return { $, say, follow, progress, capture };
})();
