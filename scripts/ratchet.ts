// Ratchet: metrics that may only shrink. Default cap: 400 lines per file,
// @ts-expect-error count 0. Vendored shadcn primitives under components/ui are
// third-party code and exempt from the default cap.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["engine/src", "renderer/src", "packages/contracts/src", "scripts", "e2e"];
const EXTRA_FILES = ["renderer/vite.config.ts"];
const BASELINE_PATH = join(ROOT, "ratchets.json");
const DEFAULT_MAX_LINES = 400;
const LENGTH_EXEMPT = (rel: string): boolean => rel.includes(`${sep}components${sep}ui${sep}`);

interface Baseline {
  fileLines: Record<string, number>;
  tsExpectError: number;
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function countLines(text: string): number {
  return text.split("\n").length;
}

function countTsExpectError(text: string): number {
  return text.split("@ts-expect-error").length - 1;
}

const files = [
  ...SCAN_DIRS.map((dir) => join(ROOT, dir))
    .filter((dir) => existsSync(dir))
    .flatMap(collectFiles),
  ...EXTRA_FILES.map((file) => join(ROOT, file)).filter((file) => existsSync(file)),
];

const fileLines: Record<string, number> = {};
let tsExpectError = 0;
for (const file of files) {
  const rel = relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  fileLines[rel] = countLines(text);
  if (rel !== "scripts/ratchet.ts") tsExpectError += countTsExpectError(text);
}

if (process.argv.includes("--report")) {
  console.log(JSON.stringify({ fileLines, tsExpectError }, null, 2));
  process.exit(0);
}

if (process.argv.includes("--write")) {
  const oversized: Record<string, number> = {};
  for (const [rel, lines] of Object.entries(fileLines)) {
    if (lines > DEFAULT_MAX_LINES && !LENGTH_EXEMPT(rel)) oversized[rel] = lines;
  }
  const baselineText = JSON.stringify({ fileLines: oversized, tsExpectError }, null, 2) + "\n";
  await Bun.write(BASELINE_PATH, baselineText);
  console.log(`wrote ${BASELINE_PATH} with ${Object.keys(oversized).length} length baselines`);
  process.exit(0);
}

if (!existsSync(BASELINE_PATH)) {
  console.error("ratchets.json missing — run `bun run scripts/ratchet.ts --write` once after the migration baseline.");
  process.exit(1);
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Baseline;
const failures: string[] = [];

for (const [rel, lines] of Object.entries(fileLines)) {
  const allowed = baseline.fileLines[rel];
  if (allowed !== undefined) {
    if (lines > allowed) failures.push(`${rel} grew to ${lines} lines; ratchet allows ${allowed}.`);
    continue;
  }
  if (lines > DEFAULT_MAX_LINES && !LENGTH_EXEMPT(rel)) {
    failures.push(
      `${rel} is ${lines} lines (> ${DEFAULT_MAX_LINES}) and has no ratchet entry — split the file or add a baseline entry after review.`,
    );
  }
}

for (const rel of Object.keys(baseline.fileLines)) {
  if (!(rel in fileLines)) {
    failures.push(`ratchets.json still lists ${rel}, which no longer exists — shrink the baseline.`);
  } else if (fileLines[rel]! < baseline.fileLines[rel]!) {
    failures.push(`${rel} shrank to ${fileLines[rel]} lines — lower its ratchet entry (only shrinks allowed).`);
  }
}

if (tsExpectError > baseline.tsExpectError) {
  failures.push(`@ts-expect-error count rose to ${tsExpectError}; ratchet allows ${baseline.tsExpectError}.`);
} else if (tsExpectError < baseline.tsExpectError) {
  failures.push(`@ts-expect-error count fell to ${tsExpectError} — lower the ratchet entry (only shrinks allowed).`);
}

if (failures.length > 0) {
  console.error("ratchet failures:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

const empty = files.filter((file) => !LENGTH_EXEMPT(relative(ROOT, file)) && statSync(file).size === 0).length;
if (empty > 0) console.warn(`warning: ${empty} empty source file(s)`);
console.log(`ratchet ok: ${files.length} files, ${tsExpectError} ts-expect-error`);
