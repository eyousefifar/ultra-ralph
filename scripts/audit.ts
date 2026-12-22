/** Static boundary checks for the Tauri shell + Bun engine + renderer tree. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const failures: string[] = [];

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const sourceFiles = ["engine/src", "renderer/src", "packages/contracts/src", "scripts", "e2e"]
  .flatMap((dir) => walk(path.join(ROOT, dir)))
  .filter((file) => /\.(ts|tsx|js|mjs|cjs)$/.test(file));

const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

for (const file of sourceFiles) {
  const text = readFileSync(file, "utf8");
  const name = rel(file);
  if (/from ['"]node:sqlite['"]|require\(['"]node:sqlite['"]\)/.test(text)) {
    failures.push(`${name}: node:sqlite is forbidden — use bun:sqlite in engine/src/memory`);
  }
  if (/from ['"]@lydell\/node-pty['"]|from ['"]node-pty['"]/.test(text)) {
    failures.push(`${name}: node-pty is forbidden — use Bun.Terminal behind PtyDriver`);
  }
  if (/from ['"]electron['"]|require\(['"]electron['"]\)/.test(text)) {
    failures.push(`${name}: Electron import remains`);
  }
  if (/from ['"]@tauri-apps\//.test(text) && !name.startsWith("renderer/src/bridge/")) {
    failures.push(`${name}: @tauri-apps import outside renderer/src/bridge/`);
  }
  if (
    name.startsWith("renderer/src/") &&
    !name.endsWith(".test.ts") &&
    !name.endsWith(".test.tsx") &&
    /(?:from|import)\s*\(?\s*['"](?:node:[^'"]+|fs|path|child_process|os|process)['"]/.test(text)
  ) {
    failures.push(`${name}: Node built-in import in the sandboxed renderer`);
  }
}

const manifests = ["package.json", "engine/package.json", "renderer/package.json", "packages/contracts/package.json"];
const FORBIDDEN_DEPS = ["electron", "electron-builder", "electron-updater", "electron-vite", "@lydell/node-pty"];
for (const manifest of manifests) {
  const full = path.join(ROOT, manifest);
  if (!existsSync(full)) continue;
  const pkg = JSON.parse(readFileSync(full, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const dep of FORBIDDEN_DEPS) {
    if (dep in deps) failures.push(`${manifest}: forbidden dependency "${dep}"`);
  }
}

// The audit script itself mentions the literal; skip self.
const engineSqliteUsers = sourceFiles.filter(
  (file) => rel(file) !== "scripts/audit.ts" && /bun:sqlite/.test(readFileSync(file, "utf8")),
);
const badSqlite = engineSqliteUsers.filter((file) => !rel(file).startsWith("engine/src/"));
for (const file of badSqlite) failures.push(`${rel(file)}: bun:sqlite outside engine/src`);

if (failures.length > 0) {
  console.error("audit failures:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`audit ok: ${sourceFiles.length} files checked`);
