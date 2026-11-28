// Copies ONNX Runtime Web's WASM files into public/ort/<version>/ so voice input loads them from this app
// (same origin, allowed by the CSP) instead of a CDN. Runs before `next dev` and `next build`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

// Packages may be installed here or hoisted to the workspace root, so look in each node_modules up the tree.
function findUp(rel) {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const p = join(dir, "node_modules", rel);
    if (existsSync(p)) return p;
    if (dirname(dir) === dir) throw new Error(`[copy-ort] ${rel} not found in any node_modules`);
  }
}
// The copy Transformers.js uses (it may pin its own version of onnxruntime-web, nested under its own folder).
const tjs = findUp(join("@huggingface", "transformers"));
const nested = join(tjs, "node_modules", "onnxruntime-web", "package.json");
const ortPkg = existsSync(nested) ? nested : findUp(join("onnxruntime-web", "package.json"));
const { version } = JSON.parse(readFileSync(ortPkg, "utf8"));
const src = join(dirname(ortPkg), "dist");
const out = join(process.cwd(), "public", "ort", version);
mkdirSync(out, { recursive: true });
// Plain and asyncify builds: Transformers.js picks one per browser (asyncify for WebGPU, plain for old Safari).
const files = readdirSync(src).filter((f) => /^ort-wasm-simd-threaded(\.asyncify)?\.(mjs|wasm)$/.test(f));
for (const f of files) if (!existsSync(join(out, f))) copyFileSync(join(src, f), join(out, f));
console.log(`[copy-ort] onnxruntime-web ${version}: ${files.join(", ")} -> public/ort/${version}/`);
