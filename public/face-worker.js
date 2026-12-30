// Turns a picture of a face into 512 numbers that say whose it is. Runs away from the page so the picture stays smooth:
// about 30 ms on the graphics chip, half a second in browsers that cannot use it.
importScripts('/vendor/onnxruntime/ort.webgpu.min.js');
ort.env.wasm.wasmPaths = '/vendor/onnxruntime/';
ort.env.wasm.numThreads = 1;
const run = async (session, input) => (await session.run({ input: new ort.Tensor('float32', input, [1, 3, 112, 112]) })).output.data;
// A faulty graphics driver can answer wrongly without any error, so each way is tried on a pattern with a known answer.
const PATTERN = Float32Array.from({ length: 3 * 112 * 112 }, (_, i) => ((i * 37) % 255) / 127.5 - 1), ANSWER = [0.745, 0.165, 0.063, 0.005];

// 65 MB, which takes a while the first time. The page shows how far it is.
async function download() {
  const r = await fetch('/models/ir101.onnx'); if (!r.ok) throw new Error(`The model did not load: ${r.status}`);
  const file = new Uint8Array(65_596_002); let at = 0;
  for (const reader = r.body.getReader(); ;) { const { done, value } = await reader.read(); if (done) break; file.set(value, at); at += value.length; postMessage({ part: at / file.length }); }
  if (at !== file.length) throw new Error('The model did not load completely.');
  return file;
}
async function open() {
  const file = await download();
  let problem;
  for (const way of ['webgpu', 'wasm']) {
    try {
      // The option unpacks the weights once, here, and not again for every face.
      const session = await ort.InferenceSession.create(file, { executionProviders: [way], extra: { session: { disable_quant_qdq: '1' } } });
      const got = await run(session, PATTERN);
      if (ANSWER.every((v, i) => Math.abs(got[i] - v) < 0.05)) return session;
      problem = new Error(`Wrong answer from ${way}`);
    } catch (e) { problem = e; }
  }
  throw problem;
}

let model, last = Promise.resolve(); // one face at a time
onmessage = ({ data: { id, input } }) => {
  last = last.then(async () => {
    try { postMessage({ id, numbers: await run(await (model ??= open()), input) }); } catch (e) { model = null; postMessage({ id, error: String(e?.message ?? e) }); }
  });
};
