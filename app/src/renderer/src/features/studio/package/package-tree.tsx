import { observer } from 'mobx-react-lite'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { PackageStore } from '@/stores/package-store'

export interface PathGroup {
  /** Top-level directory, or `root` for files beside workflow.json. */
  label: string
  paths: string[]
}

/** Root files first, then one group per top-level directory, each sorted. */
export function groupPackagePaths(paths: readonly string[]): PathGroup[] {
  const root: string[] = []
  const dirs = new Map<string, string[]>()
  for (const path of paths) {
    if (path === '') continue
    const slash = path.indexOf('/')
    if (slash === -1) {
      root.push(path)
      continue
    }
    const dir = path.slice(0, slash)
    const list = dirs.get(dir)
    if (list) list.push(path)
    else dirs.set(dir, [path])
  }
  const byName = (left: string, right: string): number => left.localeCompare(right)
  const groups: PathGroup[] = []
  if (root.length > 0) groups.push({ label: 'root', paths: root.sort(byName) })
  for (const dir of [...dirs.keys()].sort(byName)) {
    groups.push({ label: dir, paths: (dirs.get(dir) ?? []).sort(byName) })
  }
  return groups
}

function fileLabel(path: string, group: string): string {
  return group === 'root' ? path : path.slice(group.length + 1)
}

export const PackageTree = observer(function PackageTree({ store }: { store: PackageStore }) {
  const groups = groupPackagePaths(store.paths)
  return (
    <nav data-testid="package-tree" aria-label="Package files" className="h-full min-h-0 bg-card/40">
      <ScrollArea className="h-full">
        <div className="py-2">
          {groups.map((group) => (
            <section key={group.label} className="px-2 pb-2">
              <h3 className="px-1.5 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {group.label}
              </h3>
              <ul>
                {group.paths.map((path) => {
                  const selected = path === store.selectedPath
                  return (
                    <li key={path}>
                      <button
                        type="button"
                        data-testid={`package-file-${path}`}
                        aria-current={selected ? 'true' : undefined}
                        title={path}
                        className={`block w-full truncate rounded-sm px-1.5 py-1 text-left font-mono text-[12px] ${
                          selected
                            ? 'bg-accent text-accent-foreground'
                            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                        }`}
                        onClick={() => void store.select(path)}
                      >
                        {fileLabel(path, group.label)}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
          {groups.length === 0 ? (
            <p className="px-3 py-2 text-[12px] text-muted-foreground">No files in this package.</p>
          ) : null}
        </div>
      </ScrollArea>
    </nav>
  )
})
