// Makes scripts/shade-area-child.ts and what it uses into one file that plain Node runs (npm "prebuild").
// Without that file older designs work their shade-free area out in the browser, as before: so this never stops a build.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function buildShadeArea(outfile = path.join(root, "scripts", "built", "shade-area.mjs")) {
  const require = createRequire(import.meta.url);
  const esbuild = createRequire(require.resolve("tsx/package.json"))("esbuild"); // comes with tsx
  await esbuild.build({
    entryPoints: [path.join(root, "scripts", "shade-area-child.ts")], outfile, bundle: true, platform: "node", format: "esm", target: "node20",
    tsconfig: path.join(root, "tsconfig.json"), logLevel: "error", legalComments: "none",
  });
  return outfile;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildShadeArea().then((f) => console.log(`shade-area: ${path.relative(root, f)}`), (e) => console.warn(`shade-area: not made (${e?.message ?? e}); older designs work it out in the browser`));
}
