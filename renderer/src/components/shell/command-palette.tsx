import { useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { appModeStore } from "@/stores/app-mode-store";
import { runStore } from "@/stores/run-store";
import { type TabId } from "./tab-ids";

const openNow = { current: false };
let setOpenExternal: ((open: boolean) => void) | null = null;

function substringFilter(value: string, search: string): number {
  const needle = search.trim().toLowerCase();
  if (needle === "") return 1;
  return value.toLowerCase().includes(needle) ? 1 : 0;
}

/** Capture-phase so this stays ahead of the review sheet and the project menu. */
function onPaletteKey(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    event.stopPropagation();
    setOpenExternal?.(!openNow.current);
    return;
  }
  if (event.key === "Escape" && openNow.current) {
    event.preventDefault();
    event.stopImmediatePropagation();
    setOpenExternal?.(false);
  }
}

function onPaletteOpenRequest(): void {
  setOpenExternal?.(true);
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", onPaletteKey, true);
  window.addEventListener("ultra-open-palette", onPaletteOpenRequest);
}

export interface CommandPaletteProps {
  onNavigate: (tab: TabId) => void;
}

/** Command palette (cmdk). State stays here so opening it does not re-render the surface. */
export const CommandPalette = observer(function CommandPalette({ onNavigate }: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const tabs = appModeStore.tabs;
  openNow.current = open;

  useEffect(() => {
    setOpenExternal = setOpen;
    return () => {
      if (setOpenExternal === setOpen) setOpenExternal = null;
      openNow.current = false;
    };
  }, []);

  const go = (tab: TabId): void => {
    onNavigate(tab);
    setOpen(false);
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen} showCloseButton={false} filter={substringFilter}>
      <div data-testid="command-palette">
        <CommandInput data-testid="command-palette-input" placeholder="Jump to a surface…" />
        <CommandList>
          <CommandEmpty>No matching command.</CommandEmpty>
          <CommandGroup>
            {tabs.map((tab) => (
              <CommandItem key={tab.id} data-testid={`palette-${tab.id}`} value={tab.label} onSelect={() => go(tab.id)}>
                {tab.label}
              </CommandItem>
            ))}
            <CommandItem
              data-testid="palette-review"
              value="Open run review"
              onSelect={() => {
                setOpen(false);
                onNavigate("graph");
                runStore.start();
              }}
            >
              Open run review
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </div>
    </CommandDialog>
  );
});
