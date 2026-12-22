import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { observer } from "mobx-react-lite";
import { Check, ChevronDown, FileText, Folder, FolderOpen } from "lucide-react";
import { projectBasename, projectStore } from "@/stores/project-store";
import { runStore } from "@/stores/run-store";
import { cn } from "@/lib/utils";

function paletteOpen(): boolean {
  return document.querySelector('[data-testid="command-palette-input"]') !== null;
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold tracking-[0.02em] text-muted-foreground">{children}</p>
  );
}

function MenuCheck() {
  return <Check aria-hidden className="size-3.5 shrink-0 text-accent-ink" />;
}

interface MenuPosition {
  left: number;
  top: number;
  width: number;
}

/** Project menu: native picker, recent directories, and top-level graphs. */
export const ProjectMenu = observer(function ProjectMenu() {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const recent = projectStore.recent;
  const path = projectStore.path;
  const graphs = projectStore.graphs;
  const direct = recent.length === 0 && path === null && graphs.length === 0;

  const measure = (): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(304, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 80));
    setPosition({ left, top, width });
  };

  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const onResize = (): void => measure();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || popupRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (paletteOpen() || runStore.reviewOpen) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const popupStyle: CSSProperties | undefined = position
    ? {
        position: "fixed",
        left: position.left,
        top: position.top,
        width: position.width,
        maxHeight: `calc(100vh - ${position.top + 12}px)`,
      }
    : undefined;

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="project-select"
        aria-haspopup={direct ? undefined : "menu"}
        aria-expanded={direct ? undefined : open}
        title={path ?? "Open a project folder"}
        className={cn(
          "no-drag flex h-8 max-w-[15rem] items-center gap-1.5 rounded-[8px] border border-transparent px-2 text-[12px] font-medium transition-colors",
          "hover:border-border hover:bg-surface-hover",
          path ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          open && "border-border bg-surface-hover text-foreground",
        )}
        onClick={(event) => {
          event.stopPropagation();
          if (direct) {
            void projectStore.select();
            return;
          }
          const next = !open;
          setOpen(next);
          if (next) void projectStore.refreshLists();
        }}
      >
        <Folder aria-hidden className={cn("size-3.5 shrink-0", path ? "text-accent-ink" : "text-muted-foreground")} />
        <span className="min-w-0 truncate">{path ? projectBasename(path) : "Open project"}</span>
        {!direct && (
          <ChevronDown
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        )}
      </button>
      {open && position
        ? createPortal(
            <div
              ref={popupRef}
              role="menu"
              aria-label="Project"
              data-testid="project-menu"
              style={popupStyle}
              className="no-drag z-[130] flex flex-col overflow-hidden rounded-[14px] border border-border-strong bg-popover text-popover-foreground shadow-pop"
            >
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5">
                {path !== null && (
                  <section aria-label="Current project" className="pb-1">
                    <SectionLabel>Current project</SectionLabel>
                    <div className="flex items-center gap-2.5 rounded-[9px] bg-accent-soft px-2.5 py-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-card text-accent-ink shadow-xs">
                        <Folder aria-hidden className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-semibold text-foreground">
                          {projectBasename(path)}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">{path}</span>
                      </span>
                      <MenuCheck />
                    </div>
                  </section>
                )}
                {recent.length > 0 && (
                  <section
                    aria-label="Recent projects"
                    className={cn(path !== null && "mt-0.5 border-t border-border pt-0.5")}
                  >
                    <SectionLabel>Recent projects</SectionLabel>
                    {recent.map((dir) => {
                      const current = dir === path;
                      return (
                        <button
                          key={dir}
                          type="button"
                          role="menuitem"
                          data-testid="project-recent"
                          aria-label={dir}
                          aria-current={current ? "true" : undefined}
                          className="group flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left transition-colors hover:bg-surface-hover"
                          onClick={() => {
                            setOpen(false);
                            void projectStore.openRecent(dir);
                          }}
                        >
                          <Folder
                            aria-hidden
                            className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-accent-ink"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12.5px] font-medium text-foreground">
                              {projectBasename(dir)}
                            </span>
                            <span className="block truncate text-[11px] text-muted-foreground">{dir}</span>
                          </span>
                          {current && <MenuCheck />}
                        </button>
                      );
                    })}
                  </section>
                )}
                {path !== null && (
                  <section aria-label="Graphs" className={cn("mt-0.5 border-t border-border pt-0.5")}>
                    <SectionLabel>Graphs</SectionLabel>
                    {graphs.length === 0 ? (
                      <p className="px-2.5 py-1.5 text-[11.5px] text-muted-foreground">
                        No .graph files in this folder.
                      </p>
                    ) : (
                      graphs.map((name) => {
                        const current =
                          projectStore.graphFile === name || projectBasename(projectStore.graphFile ?? "") === name;
                        return (
                          <button
                            key={name}
                            type="button"
                            role="menuitem"
                            data-testid={`project-graph-${name}`}
                            aria-current={current ? "true" : undefined}
                            className="group flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left transition-colors hover:bg-surface-hover"
                            onClick={() => {
                              setOpen(false);
                              void projectStore.openGraph(name);
                            }}
                          >
                            <FileText
                              aria-hidden
                              className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-accent-ink"
                            />
                            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
                              {name}
                            </span>
                            {current && <MenuCheck />}
                          </button>
                        );
                      })
                    )}
                  </section>
                )}
              </div>
              <div className="border-t border-border bg-secondary/50 p-1.5">
                <button
                  type="button"
                  role="menuitem"
                  data-testid="project-menu-select"
                  className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[12.5px] font-medium text-foreground transition-colors hover:bg-surface-hover"
                  onClick={() => {
                    setOpen(false);
                    void projectStore.select();
                  }}
                >
                  <FolderOpen aria-hidden className="size-4 shrink-0 text-accent-ink" />
                  <span className="flex-1">Open folder…</span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
});
