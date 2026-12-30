// Puts the pages and the models they need into dist, which is all that Vercel shows to the world.
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PIECES = {
  '': 'public',
  'vendor/face-api.js': 'node_modules/@vladmandic/face-api/dist/face-api.js',
  'vendor/onnxruntime': 'vendor/onnxruntime',
  ...Object.fromEntries(['ssd_mobilenetv1_model', 'face_landmark_68_model'].flatMap((n) => [`${n}-weights_manifest.json`, `${n}.bin`]).map((f) => [`models/${f}`, `node_modules/@vladmandic/face-api/model/${f}`])),
  ...Object.fromEntries(['ir101.onnx', 'facemesh.json', 'facemesh.bin'].map((f) => [`models/${f}`, `models/${f}`])),
};
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  rmSync('dist', { recursive: true, force: true });
  for (const [to, from] of Object.entries(PIECES)) cpSync(from, `dist/${to}`, { recursive: true });
}
