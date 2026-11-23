import { useEffect, useRef, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { projectBasename, projectStore } from '@/stores/project-store'
import { runStore } from '@/stores/run-store'

function paletteOpen(): boolean {
  return document.querySelector('[data-testid="command-palette-input"]') !== null
}

/** Project menu: native picker, recent directories, and top-level graphs. */
export const ProjectMenu = observer(function ProjectMenu() {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDoc = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (paletteOpen() || runStore.reviewOpen) return
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const toggle = (): void => {
    setOpen((value) => {
      const next = !value
      if (next) void projectStore.refreshLists()
      return next
    })
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-testid="project-select"
        aria-haspopup="menu"
        aria-expanded={open}
        title={projectStore.path ?? 'Select a project directory'}
        className="no-drag max-w-[12rem] truncate rounded-md px-1.5 py-1 text-[12px] text-muted-foreground hover:bg-secondary hover:text-foreground"
        onClick={(event) => {
          event.stopPropagation()
          toggle()
        }}
      >
        {projectStore.label}
      </button>
      {open && (
        <div
          role="menu"
          data-testid="project-menu"
          className="no-drag absolute top-full left-0 z-30 mt-1 flex min-w-[240px] flex-col rounded-[10px] border bg-card p-1 shadow-float"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="project-menu-select"
            className="rounded-md px-2.5 py-2 text-left text-[12px] hover:bg-accent-soft"
            onClick={() => {
              setOpen(false)
              void projectStore.select()
            }}
          >
            Select project
          </button>
          {projectStore.recent.map((dir) => (
            <button
              key={dir}
              type="button"
              role="menuitem"
              data-testid="project-recent"
              aria-label={dir}
              className="rounded-md px-2.5 py-2 text-left text-[12px] hover:bg-accent-soft"
              onClick={() => {
                setOpen(false)
                void projectStore.openRecent(dir)
              }}
            >
              {projectBasename(dir)}
            </button>
          ))}
          {projectStore.path !== null &&
            projectStore.graphs.map((name) => (
              <button
                key={name}
                type="button"
                role="menuitem"
                data-testid={`project-graph-${name}`}
                className="rounded-md px-2.5 py-2 text-left text-[12px] hover:bg-accent-soft"
                onClick={() => {
                  setOpen(false)
                  void projectStore.openGraph(name)
                }}
              >
                {name}
              </button>
            ))}
        </div>
      )}
    </div>
  )
})
