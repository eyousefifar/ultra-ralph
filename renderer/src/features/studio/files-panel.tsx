import { useState } from "react";
import { observer } from "mobx-react-lite";
import { readPaths } from "@shared/studio/document";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { studioStore } from "@/stores/studio-store";
import { cn } from "@/lib/utils";

export const FilesPanel = observer(function FilesPanel() {
  const [name, setName] = useState("");
  const reads = readPaths(studioStore.doc?.selectedText ?? "");
  const onAgent = studioStore.panelPath !== "" && reads.includes(studioStore.panelPath);
  const draft = studioStore.isDraft;
  return (
    <div
      data-testid="studio-files"
      className="absolute inset-y-0 right-0 z-20 flex w-[420px] flex-col border-l border-border bg-card shadow-float"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="min-w-0">
          <span className="text-[12.5px] font-semibold text-foreground">Files</span>
          <p className="text-[10.5px] text-muted-foreground">Project markdown</p>
        </div>
        <Button type="button" variant="ghost" size="xs" onClick={() => studioStore.closeFiles()}>
          Close
        </Button>
      </div>
      <ul className="max-h-40 overflow-auto border-b border-border py-1 text-[12px]">
        {studioStore.paths.map((path) => (
          <li key={path}>
            <button
              type="button"
              className={cn(
                "block w-full truncate px-3 py-1 text-left font-mono text-[11.5px] transition-colors",
                path === studioStore.panelPath
                  ? "bg-accent-soft text-accent-ink"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
              onClick={() => void studioStore.selectListed(path)}
            >
              {path}
            </button>
          </li>
        ))}
      </ul>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap bg-code px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground">
        {studioStore.panelText}
      </pre>
      <div className="flex flex-wrap gap-2 border-t border-border p-3">
        <Button
          type="button"
          data-testid="files-edit"
          variant="outline"
          size="xs"
          disabled={studioStore.panelPath === ""}
          onClick={() => {
            if (!studioStore.panelPath) return;
            studioStore.editTarget(studioStore.panelPath);
            studioStore.closeFiles();
          }}
        >
          Edit with harness
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!draft || onAgent || studioStore.panelPath === ""}
          onClick={() => studioStore.addToAgent(studioStore.panelPath)}
        >
          {onAgent ? "On this agent" : "Add to agent"}
        </Button>
      </div>
      <form
        className="flex gap-2 border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void studioStore.createFile(name);
          setName("");
        }}
      >
        <Input
          aria-label="New file"
          className="h-8 min-w-0 flex-1 text-[12px]"
          placeholder="voice or docs/voice"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" data-testid="files-add" size="sm" variant="outline">
          Add
        </Button>
      </form>
    </div>
  );
});
