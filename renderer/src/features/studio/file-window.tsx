import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { studioStore } from "@/stores/studio-store";

export const FileWindow = observer(function FileWindow() {
  const sheet = studioStore.window;
  if (!sheet) return null;
  return (
    <div
      data-testid="studio-files"
      className="absolute inset-y-0 right-0 z-20 flex w-[480px] flex-col border-l border-border bg-card shadow-float"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-foreground">{sheet.title}</span>
        <Button type="button" variant="ghost" size="xs" onClick={() => studioStore.closeWindow()}>
          Close
        </Button>
      </div>
      <pre
        data-testid="studio-window-text"
        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap bg-code px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground"
      >
        {sheet.text}
      </pre>
      {sheet.edit ? (
        <div className="border-t border-border p-3">
          <Button
            type="button"
            data-testid="window-edit"
            variant="outline"
            size="xs"
            onClick={() => {
              studioStore.editTarget(sheet.path);
              studioStore.closeWindow();
            }}
          >
            Edit with harness
          </Button>
        </div>
      ) : null}
    </div>
  );
});
