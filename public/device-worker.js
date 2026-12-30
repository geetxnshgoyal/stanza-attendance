// Looks for a phone, tablet, screen or print in the camera picture. Runs away from the page so the picture stays smooth.
importScripts('/vendor/onnxruntime/ort.wasm.min.js');
ort.env.wasm.wasmPaths = '/vendor/onnxruntime/';
ort.env.wasm.numThreads = 1;
const N = 640, NAMES = { 1: 'person', 17: 'frame', 19: 'book', 38: 'tv', 62: 'phone', 74: 'laptop', 80: 'mirror', 244: 'tablet', 277: 'card', 282: 'paper' };
let model;
onmessage = async ({ data: { id, pixels } }) => {
  try {
    const session = await (model ??= ort.InferenceSession.create('/real-models/device.onnx', { executionProviders: ['wasm'] }));
    const input = new Float32Array(3 * N * N);
    for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) input[c * N * N + i] = pixels[i * 4 + c] / 255;
    const { logits, pred_boxes: { data: box } } = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, N, N]) });
    const [, rows, kinds] = logits.dims, found = [];
    for (let r = 0; r < rows; r++) for (const k in NAMES) {
      const score = 1 / (1 + Math.exp(-logits.data[r * kinds + Number(k)]));
      if (score > 0.25) found.push([NAMES[k], score, box[r * 4] - box[r * 4 + 2] / 2, box[r * 4 + 1] - box[r * 4 + 3] / 2, box[r * 4] + box[r * 4 + 2] / 2, box[r * 4 + 1] + box[r * 4 + 3] / 2]);
    }
    postMessage({ id, found }); // sides from 0 to 1
  } catch (e) { model = null; postMessage({ id, error: String(e?.message ?? e) }); }
};
