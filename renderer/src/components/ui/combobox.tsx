import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  hint?: string;
  group?: string;
  disabled?: boolean;
  /** Leading visual, e.g. a small glyph or status dot. */
  leading?: ReactNode;
}

export interface ComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly ComboboxOption[];
  placeholder?: string;
  "aria-label"?: string;
  "data-testid"?: string;
  id?: string;
  disabled?: boolean;
  loading?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  /** Optional note pinned to the bottom of the popup (e.g. unavailable reason). */
  note?: string;
  className?: string;
  triggerClassName?: string;
  popupClassName?: string;
  /** Render the trigger content with a compact style (for toolbars). */
  compact?: boolean;
  /** Extra content after the selected value in the trigger. */
  aside?: ReactNode;
}

interface PopupPosition {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: "top" | "bottom";
}

/** Portaled searchable select. Never clipped by an ancestor's overflow. */
export function Combobox({
  value,
  onChange,
  options,
  placeholder = "Select…",
  "aria-label": ariaLabel,
  "data-testid": testId,
  id,
  disabled = false,
  loading = false,
  searchable,
  searchPlaceholder = "Search…",
  emptyText = "No matches",
  note,
  className,
  triggerClassName,
  popupClassName,
  compact = false,
  aside,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<PopupPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const canSearch = searchable ?? options.length > 7;

  const selected = options.find((option) => option.value === value);
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (needle === "") return options;
    return options.filter((option) =>
      `${option.label} ${option.description ?? ""} ${option.value} ${option.group ?? ""}`
        .toLowerCase()
        .includes(needle),
    );
  }, [needle, options]);

  const enabled = filtered.filter((option) => !option.disabled);
  const clampedActive = enabled.length === 0 ? -1 : Math.min(active, enabled.length - 1);

  const measure = (): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const viewportH = window.innerHeight;
    const spaceBelow = viewportH - rect.bottom - gap - 12;
    const spaceAbove = rect.top - gap - 12;
    const placement: "top" | "bottom" = spaceBelow >= 220 || spaceBelow >= spaceAbove ? "bottom" : "top";
    const available = placement === "bottom" ? spaceBelow : spaceAbove;
    const maxHeight = Math.max(160, Math.min(340, available));
    const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const top = placement === "bottom" ? rect.bottom + gap : rect.top - gap;
    setPosition({ left, top, width, maxHeight, placement });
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
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const index = filtered.findIndex((option) => option.value === value && !option.disabled);
    setActive(index >= 0 ? enabled.findIndex((option) => option.value === value) : 0);
    if (canSearch) {
      const timer = setTimeout(() => searchRef.current?.focus(), 0);
      return () => clearTimeout(timer);
    }
  }, [open]);

  const choose = (next: string): void => {
    onChange(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (enabled.length === 0) return;
      setActive((current) => (Math.min(current, enabled.length - 1) + 1) % enabled.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (enabled.length === 0) return;
      setActive((current) => (Math.min(current, enabled.length - 1) - 1 + enabled.length) % enabled.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const choice = enabled[clampedActive];
      if (choice) choose(choice.value);
    }
  };

  const popupStyle: CSSProperties | undefined = position
    ? {
        position: "fixed",
        left: position.left,
        top: position.top,
        width: position.width,
        maxHeight: position.maxHeight,
        transform: position.placement === "top" ? "translateY(-100%)" : undefined,
      }
    : undefined;

  let lastGroup: string | undefined;
  let flatIndex = -1;

  return (
    <div ref={rootRef} className={cn("relative min-w-0", className)} onKeyDown={open ? onKeyDown : undefined}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        data-testid={testId}
        data-value={value}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "group flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-control)] border border-border-strong bg-card text-left text-foreground shadow-xs outline-none transition-[border-color,box-shadow,background-color] duration-150",
          "hover:border-ring/60 hover:bg-surface-hover/60 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30",
          "disabled:cursor-not-allowed disabled:opacity-50",
          compact ? "h-7 px-2 text-[12px]" : "h-8 px-2.5 text-[12.5px]",
          open && "border-ring ring-2 ring-ring/25",
          triggerClassName,
        )}
      >
        {selected?.leading ? <span className="flex shrink-0 items-center">{selected.leading}</span> : null}
        <span className={cn("min-w-0 flex-1 truncate", selected ? "text-foreground" : "text-muted-foreground")}>
          {selected ? selected.label : loading ? "Loading…" : placeholder}
        </span>
        {selected?.hint ? (
          <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {selected.hint}
          </span>
        ) : null}
        {aside}
        <ChevronDown
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </button>
      {open && position
        ? createPortal(
            <div
              ref={popupRef}
              data-testid={testId ? `${testId}-popup` : undefined}
              style={popupStyle}
              className={cn(
                "z-[120] flex flex-col overflow-hidden rounded-[14px] border border-border-strong bg-popover text-popover-foreground shadow-pop",
                popupClassName,
              )}
            >
              {canSearch ? (
                <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
                  <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <input
                    ref={searchRef}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setActive(0);
                    }}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    aria-controls={listId}
                    className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-text-3"
                  />
                  {query !== "" ? (
                    <button
                      type="button"
                      aria-label="Clear search"
                      className="text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        setQuery("");
                        setActive(0);
                        searchRef.current?.focus();
                      }}
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div
                id={listId}
                role="listbox"
                aria-label={ariaLabel}
                aria-activedescendant={clampedActive >= 0 ? `${listId}-opt-${clampedActive}` : undefined}
                className="min-h-0 flex-1 overflow-y-auto p-1.5"
              >
                {loading ? (
                  <p className="px-2.5 py-3 text-[12px] text-muted-foreground">Loading…</p>
                ) : filtered.length === 0 ? (
                  <p className="px-2.5 py-3 text-[12px] text-muted-foreground">{emptyText}</p>
                ) : (
                  filtered.map((option) => {
                    const showGroup = option.group !== undefined && option.group !== lastGroup;
                    lastGroup = option.group;
                    if (option.disabled) {
                      return (
                        <div key={option.value}>
                          {showGroup ? (
                            <p className="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-muted-foreground">
                              {option.group}
                            </p>
                          ) : null}
                          <div className="flex items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-[12.5px] text-muted-foreground opacity-60">
                            {option.leading}
                            <span className="min-w-0 flex-1 truncate">{option.label}</span>
                            {option.hint ? <span className="text-[10.5px]">{option.hint}</span> : null}
                          </div>
                        </div>
                      );
                    }
                    flatIndex += 1;
                    const index = flatIndex;
                    const activeOption = index === clampedActive;
                    const isSelected = option.value === value;
                    return (
                      <div key={option.value}>
                        {showGroup ? (
                          <p className="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-muted-foreground">
                            {option.group}
                          </p>
                        ) : null}
                        <button
                          type="button"
                          id={`${listId}-opt-${index}`}
                          role="option"
                          aria-selected={isSelected}
                          data-testid={testId ? `${testId}-option-${option.value}` : undefined}
                          tabIndex={-1}
                          onMouseEnter={() => setActive(index)}
                          onClick={() => choose(option.value)}
                          className={cn(
                            "flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[12.5px] transition-colors",
                            activeOption ? "bg-accent-soft text-foreground" : "text-foreground hover:bg-secondary",
                            isSelected && "font-medium",
                          )}
                        >
                          {option.leading ? <span className="flex shrink-0 items-center">{option.leading}</span> : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{option.label}</span>
                            {option.description ? (
                              <span className="mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground">
                                {option.description}
                              </span>
                            ) : null}
                          </span>
                          {option.hint ? (
                            <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                              {option.hint}
                            </span>
                          ) : null}
                          {isSelected ? <Check aria-hidden className="size-3.5 shrink-0 text-accent-ink" /> : null}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              {note ? (
                <p className="shrink-0 border-t border-border bg-secondary/60 px-3 py-2 text-[11.5px] leading-4 text-muted-foreground">
                  {note}
                </p>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
