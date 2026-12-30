// The three models that read a face, away from the page so that it stays smooth: finder finds faces, mesh reads 468
// points on one, and ir101 turns a face into the 512 numbers that say whose it is. The tablet uses the same three.
importScripts('/vendor/onnxruntime/ort.webgpu.min.js');
ort.env.wasm.wasmPaths = '/vendor/onnxruntime/';
ort.env.wasm.numThreads = 1;
const run = async (session, input, dims) => Object.fromEntries(Object.entries(await session.run({ input: new ort.Tensor('float32', input, dims) })).map(([k, v]) => [k, v.data]));
const WHO = [1, 3, 112, 112];
// A faulty graphics driver can answer wrongly without any error, so each way is tried on a pattern with a known answer.
const PATTERN = Float32Array.from({ length: 3 * 112 * 112 }, (_, i) => ((i * 37) % 255) / 127.5 - 1), ANSWER = [0.745, 0.165, 0.063, 0.005];
// Phones and iPads keep the weights packed and leave the graphics chip alone: unpacked they take 260 MB, which can close the page.
const small = new URLSearchParams(self.location.search).has('small');

// 65 MB, which takes a while the first time. The page shows how far it is.
async function download() {
  const r = await fetch('/models/ir101.onnx'); if (!r.ok) throw new Error(`The model did not load: ${r.status}`);
  const file = new Uint8Array(65_596_002); let at = 0;
  for (const reader = r.body.getReader(); ;) { const { done, value } = await reader.read(); if (done) break; file.set(value, at); at += value.length; postMessage({ part: at / file.length }); }
  if (at !== file.length) throw new Error('The model did not load completely.');
  return file;
}
async function recogniser() {
  const file = await download(); let problem;
  for (const way of small ? ['wasm'] : ['webgpu', 'wasm']) {
    try {
      // The option unpacks the weights once, here, and not again for every face.
      const session = await ort.InferenceSession.create(file, { executionProviders: [way], ...(small ? {} : { extra: { session: { disable_quant_qdq: '1' } } }) });
      const got = (await run(session, PATTERN, WHO)).output;
      if (ANSWER.every((v, i) => Math.abs(got[i] - v) < 0.05)) return session;
      problem = new Error(`Wrong answer from ${way}`);
    } catch (e) { problem = e; }
  }
  throw problem;
}
const plain = (name) => () => ort.InferenceSession.create(`/models/${name}.onnx`, { executionProviders: ['wasm'] });
const open = { finder: plain('finder'), mesh: plain('mesh'), who: recogniser }, models = {};

let last = Promise.resolve(); // one question at a time
onmessage = ({ data: { id, model, input, dims } }) => {
  last = last.then(async () => {
    try { const session = await (models[model] ??= open[model]()); postMessage({ id, out: input ? await run(session, input, dims) : null }); } catch (e) { models[model] = null; postMessage({ id, error: String(e?.message ?? e) }); }
  });
};
