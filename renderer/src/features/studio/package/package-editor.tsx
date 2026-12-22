import { Button } from "@/components/ui/button";

export interface PackageEditorProps {
  path: string;
  text: string;
  dirty: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
}

/** A plain monospace textarea. CodeMirror comes in a later slice. */
export function PackageEditor({ path, text, dirty, onChange, onSave }: PackageEditorProps) {
  const save = (): void => {
    if (path === "" || !dirty) return;
    onSave();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border bg-card/40 px-3 py-1.5 text-[11px]">
        <span className="truncate font-mono text-muted-foreground" title={path}>
          {path || "No file selected"}
        </span>
        {dirty ? <span className="text-muted-foreground">Unsaved</span> : null}
        <Button
          type="button"
          data-testid="package-save"
          variant="outline"
          size="xs"
          className="ml-auto"
          disabled={path === "" || !dirty}
          onClick={save}
        >
          Save
        </Button>
      </div>
      {path === "" ? (
        <p className="p-4 text-[12px] text-muted-foreground">Select a file to edit.</p>
      ) : (
        <textarea
          data-testid="package-editor"
          aria-label={`Edit ${path}`}
          className="min-h-0 w-full flex-1 resize-none bg-background p-3 font-mono text-[12px] leading-relaxed text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          spellCheck={false}
          wrap="off"
          value={text}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              save();
            }
          }}
        />
      )}
    </div>
  );
}
