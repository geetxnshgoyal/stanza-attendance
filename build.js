// Puts the pages and the models they need into dist, which is all that Vercel shows to the world.
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PIECES = {
  '': 'public',
  'vendor/onnxruntime': 'vendor/onnxruntime',
  'models/ir101.onnx': 'models/ir101.onnx',
  'models/finder.onnx': 'tablet/models/finder.onnx',
  'models/mesh.onnx': 'tablet/models/mesh.onnx',
};
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  rmSync('dist', { recursive: true, force: true });
  for (const [to, from] of Object.entries(PIECES)) cpSync(from, `dist/${to}`, { recursive: true });
}
