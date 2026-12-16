// Copies the tape-reading OCR (tesseract.js worker, its WebAssembly core and the English digits model) into
// public/ocr, so the survey app loads it from our own server: no CDN, works on the roof once it has loaded.
// Runs before every build (npm "prebuild"); public/ocr is not kept in git.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const out = join(process.cwd(), "public", "ocr");
mkdirSync(out, { recursive: true });
const dir = (pkg) => dirname(require.resolve(`${pkg}/package.json`));
const files = [
  [join(dir("tesseract.js"), "dist", "worker.min.js"), "worker.min.js"],
  ...["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"].map((f) => [join(dir("tesseract.js-core"), f), f]),
  [join(dir("@tesseract.js-data/eng"), "4.0.0_best_int", "eng.traineddata.gz"), "eng.traineddata.gz"],
];
let n = 0;
for (const [from, to] of files) {
  if (!existsSync(from)) { console.warn(`copy-ocr: missing ${from} (tape reading will fall back to typing)`); continue; }
  copyFileSync(from, join(out, to)); n++;
}
console.log(`copy-ocr: ${n}/${files.length} files in public/ocr`);
