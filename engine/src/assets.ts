import fs from "node:fs";
import path from "node:path";

function dirHasFixture(dir: string): boolean {
  try {
    return fs.statSync(path.join(dir, "graph-run.json")).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the fixtures directory in both `bun run` dev and `bun compile --asset`
 * builds. Searches explicit overrides, cwd, the source tree, and Bun's embedded
 * virtual filesystem (`/$bunfs`) before falling back to the repo path.
 */
export function fixturesRoot(): string {
  const env = process.env;
  const candidates: string[] = [];
  if (env.ULTRA_FIXTURES_DIR) candidates.push(env.ULTRA_FIXTURES_DIR);
  candidates.push(path.join(process.cwd(), "fixtures"));
  candidates.push(path.resolve(import.meta.dir, "..", "..", "fixtures"));
  candidates.push(path.resolve(import.meta.dir, "..", "fixtures"));
  candidates.push("/$bunfs/fixtures");
  candidates.push("/$bunfs/root/fixtures");
  try {
    const embedded = (
      Bun as unknown as {
        embeddedFiles?: ReadonlyArray<Blob & { name?: string }>;
      }
    ).embeddedFiles;
    if (Array.isArray(embedded)) {
      for (const entry of embedded) {
        const name = entry.name ?? "";
        if (!name.endsWith("graph-run.json")) continue;
        const dir = path.dirname(name);
        const resolved = path.isAbsolute(dir) ? dir : path.join("/$bunfs/root", dir);
        if (!candidates.includes(resolved)) candidates.push(resolved);
      }
    }
  } catch {
    /* embeddedFiles is not available outside compiled builds */
  }
  for (const dir of candidates) {
    if (dirHasFixture(dir)) return dir;
  }
  return candidates[1] ?? path.join(process.cwd(), "fixtures");
}

export function fixturePath(name: string): string {
  return path.join(fixturesRoot(), name);
}

export function bundledWorkflowsRoot(override?: string | null): string {
  const candidates = [
    ...(override ? [override] : []),
    process.env.ULTRA_WORKFLOWS_ROOT,
    path.join(process.cwd(), "fixtures", "workflows"),
    path.resolve(import.meta.dir, "..", "..", "fixtures", "workflows"),
    path.resolve(import.meta.dir, "..", "fixtures", "workflows"),
    "/$bunfs/fixtures/workflows",
    "/$bunfs/root/fixtures/workflows",
  ].filter((item): item is string => typeof item === "string" && item !== "");
  for (const dir of candidates) {
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
      const hasWorkflow = fs.readdirSync(dir).some((name) => {
        try {
          return (
            fs.statSync(path.join(dir, name)).isDirectory() && fs.existsSync(path.join(dir, name, "workflow.json"))
          );
        } catch {
          return false;
        }
      });
      if (hasWorkflow) return dir;
    } catch {
      /* keep looking */
    }
  }
  return candidates[0] ?? path.join(process.cwd(), "fixtures", "workflows");
}
