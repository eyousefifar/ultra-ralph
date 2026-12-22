import { useState } from "react";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { HARNESS_OPTIONS } from "@/lib/harnesses";
import { modelsStore } from "@/stores/models-store";
import { studioStore } from "@/stores/studio-store";

export const HarnessPane = observer(function HarnessPane() {
  const [draft, setDraft] = useState("");
  const target = studioStore.displayTarget;
  const harnessOptions: ComboboxOption[] = HARNESS_OPTIONS.map((option) => ({
    value: option.id,
    label: option.label,
    description: option.blurb,
    hint: option.tag,
  }));

  modelsStore.ensure(studioStore.harnessId);
  const catalog = modelsStore.catalogFor(studioStore.harnessId);
  const modelOptions: ComboboxOption[] = [
    {
      value: "",
      label: "Harness default",
      description: "Let the harness choose its model",
    },
    ...modelsStore.optionsWith(studioStore.harnessId, studioStore.model).map((model) => ({
      value: model.id,
      label: model.displayName ?? model.id,
      description: model.displayName !== undefined ? model.id : undefined,
      hint: model.isDefault === true ? "default" : undefined,
    })),
  ];
  const modelNote =
    catalog.status === "unavailable"
      ? (catalog.unavailable ?? "Model catalog unavailable — the harness default will be used.")
      : undefined;

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-l border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="text-[12px] font-semibold text-foreground">Harness</span>
        <button
          type="button"
          className="rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-accent-ink transition-colors hover:bg-accent-soft"
          onClick={() => studioStore.backToAgent()}
        >
          Edit agent.md
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[10.5px] font-medium text-muted-foreground">Harness</span>
          <Combobox
            value={studioStore.harnessId}
            onChange={(value) => studioStore.setHarness(value)}
            options={harnessOptions}
            aria-label="Harness"
            data-testid="studio-harness"
            compact
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[10.5px] font-medium text-muted-foreground">Model</span>
          <Combobox
            value={studioStore.model}
            onChange={(value) => studioStore.setModel(value)}
            options={modelOptions}
            aria-label="Model"
            data-testid="studio-model"
            placeholder="Harness default"
            note={modelNote}
            compact
          />
        </div>
      </div>
      <p
        data-testid="harness-sees"
        className="border-b border-border bg-secondary/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground"
      >
        {studioStore.sees}
      </p>
      <div data-testid="harness-log" className="min-h-0 flex-1 space-y-2 overflow-auto px-3 py-2 text-[12px]">
        {studioStore.messages.map((message, index) => (
          <p
            key={index}
            className={
              message.role === "operator"
                ? "rounded-lg border border-border bg-accent-soft/50 px-2.5 py-1.5 text-foreground"
                : "whitespace-pre-wrap text-muted-foreground"
            }
          >
            {message.role === "operator" ? (
              <>
                <span className="mr-1.5 text-[10.5px] font-semibold text-accent-ink">you</span>
                {message.text}
              </>
            ) : (
              message.text
            )}
          </p>
        ))}
      </div>
      <form
        className="flex items-center gap-2 border-t border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          const text = draft;
          setDraft("");
          if (text.trim() !== "") void studioStore.send(text);
        }}
      >
        <Input
          data-testid="harness-line"
          className="h-8 min-w-0 flex-1 text-[12px]"
          placeholder={`Edit ${target}…`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={draft.trim() === ""}>
          Send
        </Button>
      </form>
      <p className="px-3 pb-3 text-[10.5px] leading-relaxed text-muted-foreground">
        Local transcript. The harness writes the file it is editing. A live run is watched in Execution.
      </p>
    </aside>
  );
});
