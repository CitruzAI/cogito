// Static type-check gate (SPEC 3.2): generated code is compiled against the typed
// ontology (the binding declarations the model sees) BEFORE it may enter the QuickJS-WASM chamber.
// Uses the TypeScript 5 compiler API (the repo's own `typescript` is the Go-native v7, which has no JS API):
// a warm singleton language service over an in-memory file system (never a tsc process per request), strict +
// noImplicitAny + skipLibCheck, and only the ontology plus lib.es2020 (no DOM, no Node types), so fetch, require,
// process, setTimeout and friends are simply undeclared names. Types are then stripped by esbuild (lib/sandbox.ts).
import ts from "typescript5";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type TypecheckError = { line: number; message: string };
export type TypecheckResult = { ok: boolean; errors: TypecheckError[] };

const MAIN = "/chamber/main.ts";
const ONTOLOGY = "/chamber/ontology.d.ts";
const LIB = "lib.es2020.d.ts";
/** The model's code is the body of an async function; the first line of main.ts opens it. */
const HEADER = "async function __main(): Promise<unknown> {\n";
const MAX_ERRORS = 10;

export const COMPILER_OPTIONS: ts.CompilerOptions = {
  strict: true,
  noImplicitAny: true,
  noEmit: true,
  target: ts.ScriptTarget.ES2020,
  lib: [LIB],
  types: [],
  skipLibCheck: true,
  allowJs: false,
};

let libDir: string | undefined;
// The lib .d.ts files sit next to TypeScript's own code. Ask TypeScript where that is: a bundled
// require.resolve("typescript5") turns into a module id (a number) in the Next.js server build.
const libDirectory = () => (libDir ??= dirname(ts.getDefaultLibFilePath(COMPILER_OPTIONS)));

// Parsed lib and ontology files are reused across calls: parsing lib.es2020 is most of the cost.
const cache = new Map<string, ts.SourceFile>();
function cached(key: string, name: string, text: () => string): ts.SourceFile {
  let sf = cache.get(key);
  if (!sf) {
    sf = ts.createSourceFile(name, text(), ts.ScriptTarget.ES2020, true);
    if (cache.size > 64) cache.clear();
    cache.set(key, sf);
  }
  return sf;
}

export const ontologyHash = (ontology: string) => `sha256:${createHash("sha256").update(ontology).digest("hex")}`;

function host(code: string, ontology: string): ts.CompilerHost {
  const libPath = (f: string) => join(libDirectory(), f);
  const ontologyKey = ontologyHash(ontology);
  const main = ts.createSourceFile(MAIN, `${HEADER}${code}\n}\n`, ts.ScriptTarget.ES2020, true);
  const files = (name: string): ts.SourceFile | undefined => {
    if (name === MAIN) return main;
    if (name === ONTOLOGY) return cached(ontologyKey, ONTOLOGY, () => ontology);
    const base = name.split("/").pop()!;
    if (/^lib\.[\w.]+\.d\.ts$/.test(base)) return cached(`lib:${base}`, libPath(base), () => readFileSync(libPath(base), "utf8"));
    return undefined;
  };
  return {
    getSourceFile: (name) => files(name),
    getDefaultLibFileName: () => libPath(LIB),
    getDefaultLibLocation: () => libDirectory(),
    writeFile: () => {},
    getCurrentDirectory: () => "/chamber",
    getDirectories: () => [],
    fileExists: (name) => files(name) !== undefined,
    readFile: (name) => files(name)?.text,
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
}

/**
 * A warm, in-memory language service per ontology (normally just one). It keeps the parsed lib, the ontology and
 * the checker's lib types between calls; each call only replaces main.ts and bumps its version.
 */
type Service = { ls: ts.LanguageService; setMain: (text: string) => void };
const services = new Map<string, Service>();

function service(ontology: string): Service {
  const key = ontologyHash(ontology);
  let svc = services.get(key);
  if (svc) return svc;
  const libPath = (f: string) => join(libDirectory(), f);
  const files = new Map<string, { version: number; text: string }>([[ONTOLOGY, { version: 1, text: ontology }], [MAIN, { version: 0, text: "" }]]);
  const read = (name: string): string | undefined => {
    const f = files.get(name);
    if (f) return f.text;
    const base = name.split("/").pop()!;
    if (!/^lib\.[\w.]+\.d\.ts$/.test(base)) return undefined;
    const text = readFileSync(libPath(base), "utf8");
    files.set(name, { version: 1, text });
    return text;
  };
  const lsHost: ts.LanguageServiceHost = {
    getScriptFileNames: () => [ONTOLOGY, MAIN],
    getScriptVersion: (name) => String(files.get(name)?.version ?? 1),
    getScriptSnapshot: (name) => { const t = read(name); return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t); },
    getCurrentDirectory: () => "/chamber",
    getCompilationSettings: () => COMPILER_OPTIONS,
    getDefaultLibFileName: () => libPath(LIB),
    fileExists: (name) => read(name) !== undefined,
    readFile: read,
    directoryExists: () => true,
    getDirectories: () => [],
  };
  const ls = ts.createLanguageService(lsHost, ts.createDocumentRegistry());
  svc = { ls, setMain: (text) => { const f = files.get(MAIN)!; files.set(MAIN, { version: f.version + 1, text }); } };
  if (services.size >= 4) { const [oldest] = services.keys(); services.get(oldest)?.ls.dispose(); services.delete(oldest); }
  services.set(key, svc);
  return svc;
}

/** Type-check one run_code body against the ontology. Lines are 1-based lines of the model's own code. */
export function typecheck(code: string, ontology: string): TypecheckResult {
  const svc = service(ontology);
  svc.setMain(`${HEADER}${code}\n}\n`);
  const diagnostics = [...svc.ls.getSyntacticDiagnostics(MAIN), ...svc.ls.getSemanticDiagnostics(MAIN), ...svc.ls.getCompilerOptionsDiagnostics()];
  const errors: TypecheckError[] = [];
  for (const d of diagnostics) {
    if (d.category !== ts.DiagnosticCategory.Error) continue;
    const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
    // An error inside the ontology or a lib file is our bug, not the model's: it must not block every run.
    if (d.file && d.file.fileName !== MAIN) { warnOnce(`${d.file.fileName}: ${message}`); continue; }
    const line = d.file && d.start !== undefined ? Math.max(1, d.file.getLineAndCharacterOfPosition(d.start).line) : 0;
    errors.push({ line, message: `TS${d.code}: ${message}` });
  }
  return { ok: errors.length === 0, errors: errors.slice(0, MAX_ERRORS) };
}

/** Builds the language service and checks a trivial body, so the first real question doesn't pay the start-up. */
export function warmTypecheck(ontology: string): number {
  const t0 = performance.now();
  typecheck("return null;", ontology);
  return Math.round(performance.now() - t0);
}

/** Errors inside the declarations themselves (should always be empty; a test holds it to that). */
export function ontologyErrors(ontology: string): string[] {
  const program = ts.createProgram({ rootNames: [ONTOLOGY], options: { ...COMPILER_OPTIONS, skipLibCheck: false }, host: host("return null;", ontology) });
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

const warned = new Set<string>();
function warnOnce(msg: string) {
  if (warned.has(msg)) return;
  warned.add(msg);
  console.warn(`[typecheck] ontology error (ignored): ${msg}`);
}

/** Compiler errors as the text fed back to the code-generating model. */
export function formatTypeErrors(errors: TypecheckError[]): string {
  return errors.map((e) => (e.line ? `line ${e.line}: ${e.message}` : e.message)).join("\n");
}
