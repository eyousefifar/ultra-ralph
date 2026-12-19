import { observer } from 'mobx-react-lite'
import { Button } from '@/components/ui/button'
import { PackageStore, packageStore } from '@/stores/package-store'
import { CompilerProblems } from './compiler-problems'
import { PackageEditor } from './package-editor'
import { PackageTree } from './package-tree'

export interface PackageViewProps {
  /** Injectable for tests; production uses the singleton. */
  store?: PackageStore
}

/** Package authoring: open a workflow package, browse its files, compile.
 *  Mounted by StudioView; this component does not touch the router. */
export const PackageView = observer(function PackageView({ store = packageStore }: PackageViewProps) {
  if (!store.root) {
    return (
      <div data-testid="package-view" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-[13px] text-muted-foreground">No package open. Open a folder with workflow.json.</p>
        <Button
          type="button"
          data-testid="package-open"
          size="sm"
          disabled={store.loading}
          onClick={() => void store.open()}
        >
          Open package
        </Button>
        {store.lastError ? (
          <p data-testid="package-error" role="alert" className="max-w-md text-[11px] text-destructive">
            {store.lastError}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div data-testid="package-view" className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-[12px]">
        <span className="font-medium">{store.name}</span>
        <span data-testid="package-root" className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {store.root}
        </span>
        {store.lock ? (
          <span data-testid="package-lock" className="font-mono text-[11px] text-muted-foreground">
            {store.lock.id}@{store.lock.version} · {store.lock.irHash}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            data-testid="package-open"
            variant="outline"
            size="sm"
            disabled={store.loading}
            onClick={() => void store.open()}
          >
            Open package
          </Button>
          <Button
            type="button"
            data-testid="package-compile"
            variant="outline"
            size="sm"
            disabled={store.compiling || store.loading}
            onClick={() => void store.compile()}
          >
            {store.compiling ? 'Compiling…' : 'Compile'}
          </Button>
          <Button
            type="button"
            data-testid="package-close"
            variant="ghost"
            size="sm"
            onClick={() => void store.close()}
          >
            Close
          </Button>
        </div>
      </header>
      {store.lastError ? (
        <p data-testid="package-error" role="alert" className="border-b border-border px-3 py-1 text-[11px] text-destructive">
          {store.lastError}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <aside className="w-64 shrink-0 border-r border-border">
          <PackageTree store={store} />
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          <PackageEditor
            path={store.selectedPath}
            text={store.text}
            dirty={store.dirty}
            onChange={(text) => store.edit(text)}
            onSave={() => void store.save()}
          />
        </section>
      </div>
      <CompilerProblems issues={store.issues} onSelect={(path) => void store.select(path)} />
    </div>
  )
})
