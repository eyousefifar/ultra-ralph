import fs from "node:fs";
import path from "node:path";

function isExistingDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function resolveExistingOrJoin(p: string): string {
  if (fs.existsSync(p)) return fs.realpathSync(p);
  const resolved = path.resolve(p);
  const parent = path.dirname(resolved);
  if (fs.existsSync(parent)) return path.join(fs.realpathSync(parent), path.basename(resolved));
  return resolved;
}

function nestedOrEqual(a: string, b: string): boolean {
  return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
}

function assertIsolated(projectRoot: string, dest: string): void {
  if (nestedOrEqual(projectRoot, dest)) {
    throw new Error("seedIsolatedWorkspace: dest must not equal or nest inside projectRoot (or vice versa)");
  }
}

function isWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/** Recursive working-tree copy. Skips node_modules. Symlinks are preserved
 *  only when their target stays inside the project — never followed or copied
 *  when they escape the root. Internal links are rewritten relative to their
 *  destination location so an absolute link cannot point back at the project. */
function copyTree(srcRoot: string, destRoot: string, src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) {
      let linkTarget: string;
      try {
        linkTarget = fs.readlinkSync(from);
      } catch {
        continue;
      }
      const resolved = path.resolve(path.dirname(from), linkTarget);
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(resolved);
      } catch {
        continue; // dangling/escaping symlink: do not carry it into the workspace
      }
      if (!isWithin(srcRoot, realTarget)) continue;
      const rel = path.relative(srcRoot, realTarget);
      if (rel === "node_modules" || rel.startsWith(`node_modules${path.sep}`)) continue;
      const destTarget = path.join(destRoot, rel);
      const rewritten = path.relative(path.dirname(to), destTarget);
      try {
        fs.symlinkSync(rewritten, to);
      } catch {
        /* best effort for an unusual entry */
      }
      continue;
    }
    if (entry.isDirectory()) {
      copyTree(srcRoot, destRoot, from, to);
      continue;
    }
    if (entry.isFile()) {
      fs.copyFileSync(from, to);
      try {
        fs.chmodSync(to, fs.statSync(from).mode);
      } catch {
        /* mode preservation is best effort */
      }
    }
  }
}

/**
 * Seed a live node workspace from the selected project's on-disk working tree,
 * including uncommitted and untracked files. dest must not equal or nest inside
 * projectRoot (or vice versa). The original project is not mutated.
 */
export function seedIsolatedWorkspace(projectRoot: string, dest: string): void {
  if (!isExistingDirectory(projectRoot)) {
    throw new Error("seedIsolatedWorkspace: projectRoot is not a directory");
  }
  const srcReal = fs.realpathSync(projectRoot);
  const destResolved = resolveExistingOrJoin(dest);
  assertIsolated(srcReal, destResolved);
  fs.mkdirSync(dest, { recursive: true });
  const destReal = fs.realpathSync(dest);
  assertIsolated(srcReal, destReal);
  copyTree(srcReal, destReal, srcReal, destReal);
}
