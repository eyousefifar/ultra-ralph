import { useEffect, useState } from 'react'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { runStore } from '@/stores/run-store'
import { TABS, type TabId } from './tab-ids'

export interface CommandPaletteProps {
  onNavigate: (tab: TabId) => void
}

/** Command palette (cmdk): Meta/Ctrl+K jumps to a surface or starts a run. */
export function CommandPalette({ onNavigate }: CommandPaletteProps) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const go = (tab: TabId) => {
    onNavigate(tab)
    setOpen(false)
  }

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <div data-testid="command-palette">
        <CommandInput data-testid="command-palette-input" placeholder="Go to a surface or run…" />
        <CommandList>
          <CommandEmpty>No matching command.</CommandEmpty>
          <CommandGroup heading="Navigate">
            {TABS.map((tab) => (
              <CommandItem
                key={tab.id}
                data-testid={`palette-${tab.id}`}
                value={tab.label}
                onSelect={() => go(tab.id)}
              >
                {tab.label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="Run">
            <CommandItem
              data-testid="palette-run"
              value="Run"
              onSelect={() => {
                setOpen(false)
                runStore.start()
              }}
            >
              Run ▶
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </div>
    </CommandDialog>
  )
}
