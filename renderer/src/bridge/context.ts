function record(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function extractRecentProjects(prefs: unknown): string[] {
  const state = record(prefs);
  const recent = state?.recentProjects;
  if (!Array.isArray(recent)) return [];
  return recent.filter((dir): dir is string => typeof dir === "string" && dir.trim() !== "").slice(0, 8);
}

/**
 * Bridge-side project/graph context. The shell owns prefs; the bridge caches
 * enough to attach `projectRoot`/`projectGraph` to engine RPCs. Remember:
 * selected project = recentProjects[0] ?? open.projectPath; openGraph is only
 * valid while `open.projectPath === projectRoot`.
 */
export class PrefsContext {
  projectRoot: string | null = null;
  openGraph: string | null = null;
  prefs: unknown = null;

  apply(prefs: unknown): void {
    this.prefs = prefs;
    const state = record(prefs);
    const open = record(state?.open);
    const recent = extractRecentProjects(prefs);
    const openPath = nonEmptyString(open?.projectPath);
    const selected = recent[0] ?? openPath;
    this.projectRoot = selected;
    const graph = nonEmptyString(open?.graphFile);
    this.openGraph = openPath !== null && openPath === selected && graph !== null ? graph : null;
  }

  cachePrefs(prefs: unknown): void {
    this.prefs = prefs;
  }

  select(dir: string): void {
    const base = record(this.prefs) ?? { version: 2, recentProjects: [] };
    const recents = [dir, ...extractRecentProjects(base).filter((entry) => entry !== dir)].slice(0, 8);
    const next: Record<string, unknown> = { ...base, recentProjects: recents };
    const open = record(base.open);
    const keepOpen = typeof open?.projectPath === "string" && open.projectPath === dir;
    if (keepOpen) next.open = base.open;
    else delete next.open;
    this.projectRoot = dir;
    this.openGraph = keepOpen ? nonEmptyString(open?.graphFile) : null;
    this.prefs = next;
  }

  setOpenGraph(name: string | null): void {
    const clean = nonEmptyString(name);
    this.openGraph = clean;
    if (this.openGraph === null || this.projectRoot === null) return;
    const base = record(this.prefs) ?? {
      version: 2,
      recentProjects: [this.projectRoot],
    };
    this.prefs = {
      ...base,
      open: { projectPath: this.projectRoot, graphFile: this.openGraph },
    };
  }

  recent(): string[] {
    return extractRecentProjects(this.prefs);
  }
}
