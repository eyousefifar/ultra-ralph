import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Combobox } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";
import type { ArtifactDeclT, FormFieldT } from "@shared/contracts/workflow";
import type { ArtifactRecordT, WorkflowRunEventT, WorkflowRunManifestT } from "@shared/contracts/workflow-run";
import type { WorkflowCatalogEntryT } from "@shared/contracts/workflow-ipc";
import { runArtifacts, workflowStore } from "@/stores/workflow-store";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

function asFileValue(file: File): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_FILE_BYTES) {
      reject(new Error(`${file.name} is larger than 2 MB`));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`${file.name} could not be read`));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma === -1) {
        reject(new Error(`${file.name} could not be read`));
        return;
      }
      resolve({
        name: file.name,
        size: file.size,
        type: file.type || "application/octet-stream",
        base64: result.slice(comma + 1),
      });
    };
    reader.readAsDataURL(file);
  });
}

function FormFieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: FormFieldT;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  const id = `gate-field-${field.id}`;
  const common = "text-[12px]";
  if (field.kind === "boolean") {
    return (
      <label className="flex items-center gap-2 text-[12px] text-foreground">
        <input
          id={id}
          data-testid={id}
          type="checkbox"
          checked={value === true}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          className="size-3.5 accent-[var(--accent-ink)]"
        />
        <span>
          {field.label}
          {field.required ? <span className="text-destructive"> *</span> : ""}
        </span>
      </label>
    );
  }
  if (field.kind === "select") {
    const options = (field.options ?? []).map((option) => ({
      value: option.value,
      label: option.label,
    }));
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[11.5px] font-medium text-foreground">
          {field.label}
          {field.required ? " *" : ""}
        </label>
        <Combobox
          id={id}
          data-testid={id}
          aria-label={field.label}
          value={typeof value === "string" ? value : ""}
          onChange={(next) => onChange(next)}
          options={options}
          placeholder="Choose…"
          disabled={disabled}
          emptyText="No options"
        />
      </div>
    );
  }
  if (field.kind === "textarea") {
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[11.5px] font-medium text-foreground">
          {field.label}
          {field.required ? " *" : ""}
        </label>
        <Textarea
          id={id}
          data-testid={id}
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          onChange={(event) => onChange(event.target.value)}
          className={common}
        />
      </div>
    );
  }
  if (field.kind === "file" || field.kind === "image") {
    const file = value !== null && typeof value === "object" ? (value as { name?: unknown }) : null;
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[11.5px] font-medium text-foreground">
          {field.label}
          {field.required ? " *" : ""}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id={id}
            data-testid={id}
            type="file"
            disabled={disabled}
            accept={field.kind === "image" ? "image/*" : undefined}
            className="h-8 text-[11.5px] file:text-[11.5px]"
            onChange={(event) => {
              const picked = event.target.files?.[0];
              if (!picked) return;
              void asFileValue(picked)
                .then(onChange)
                .catch(() => onChange(undefined));
            }}
          />
          {typeof file?.name === "string" ? (
            <span className="truncate text-[11px] text-muted-foreground">{file.name}</span>
          ) : null}
        </div>
      </div>
    );
  }
  if (field.kind === "color") {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-[11.5px] font-medium">
          {field.label}
          {field.required ? " *" : ""}
        </label>
        <div className="flex items-center gap-2">
          <input
            id={id}
            data-testid={id}
            type="color"
            disabled={disabled}
            value={typeof value === "string" && value.match(/^#[0-9a-fA-F]{6}$/) ? value : "#000000"}
            onChange={(event) => onChange(event.target.value)}
            className="h-8 w-12 rounded-md border border-input bg-background p-1"
          />
          <span className="font-mono text-[11px] text-muted-foreground">
            {typeof value === "string" ? value : "#000000"}
          </span>
        </div>
      </div>
    );
  }
  const inputType =
    field.kind === "number" ? "number" : field.kind === "text" || field.kind === "textarea" ? "text" : "text";
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[11.5px] font-medium text-foreground">
        {field.label}
        {field.required ? " *" : ""}
      </label>
      <Input
        id={id}
        data-testid={id}
        type={inputType}
        disabled={disabled}
        value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
        placeholder={field.placeholder}
        maxLength={field.maxLength}
        onChange={(event) => {
          if (field.kind === "number") {
            onChange(event.target.value === "" ? "" : Number(event.target.value));
          } else {
            onChange(event.target.value);
          }
        }}
        className="h-8 text-[12px]"
      />
    </div>
  );
}

function initialGateValues(fields: readonly FormFieldT[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.kind === "boolean") values[field.id] = false;
    else if (field.kind === "select") values[field.id] = "";
    else if (field.kind === "number") values[field.id] = "";
    else values[field.id] = "";
  }
  return values;
}

function gateValidationError(fields: readonly FormFieldT[], values: Record<string, unknown>): string | null {
  for (const field of fields) {
    if (field.required !== true) continue;
    const value = values[field.id];
    if (field.kind === "boolean") {
      if (value !== true) return `${field.label} must be checked.`;
      continue;
    }
    if (value === undefined || value === null || value === "") return `${field.label} is required.`;
  }
  return null;
}

function GateDecision({ manifest, busy }: { manifest: WorkflowRunManifestT; busy: boolean }) {
  const gate = manifest.pendingGate;
  if (gate === undefined) return null;
  const gateId = `${manifest.runId}:${gate.stepId}:${gate.openedAt}`;
  return <GateDecisionForm key={gateId} gate={gate} busy={busy} />;
}

function GateDecisionForm({ gate, busy }: { gate: NonNullable<WorkflowRunManifestT["pendingGate"]>; busy: boolean }) {
  const fields = gate.form ?? [];
  const [values, setValues] = useState<Record<string, unknown>>(() => initialGateValues(fields));
  const [error, setError] = useState("");
  const [localBusy, setLocalBusy] = useState(false);
  const [submittingAction, setSubmittingAction] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const submit = async (action: string): Promise<void> => {
    const problem = gateValidationError(fields, values);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setError("");
    setLocalBusy(true);
    setSubmittingAction(action);
    const notes = typeof values.notes === "string" && values.notes.trim() !== "" ? values.notes : undefined;
    const declared = new Set(fields.map((field) => field.id));
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      if (value === "" || !declared.has(key)) continue;
      cleaned[key] = value;
    }
    const ok = await workflowStore.submitGate(gate.stepId, action, cleaned, notes);
    if (!ok) {
      setLocalBusy(false);
      setSubmittingAction("");
      setError(workflowStore.lastError || "The decision could not be submitted.");
    }
  };

  return (
    <section
      data-testid="gate-panel"
      className="rounded-xl border border-accent-ink/25 bg-accent-soft/35 p-4 shadow-card"
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="border-status-orange/40 bg-status-orange/10 text-[10px] text-status-orange">
          Waiting for you
        </Badge>
        <h3 ref={headingRef} tabIndex={-1} className="text-[13.5px] font-semibold text-foreground outline-none">
          {gate.title}
        </h3>
      </div>
      <p className="mb-3 text-[11.5px] leading-relaxed text-muted-foreground">
        The run is paused. Your decision is recorded with the run's artifacts.
      </p>
      {fields.length > 0 ? (
        <div className="mb-3 flex flex-col gap-3">
          {fields.map((field) => (
            <FormFieldControl
              key={field.id}
              field={field}
              value={values[field.id]}
              disabled={busy || localBusy}
              onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
            />
          ))}
        </div>
      ) : null}
      {!fields.some((field) => field.id === "notes") ? (
        <div className="mb-3 flex flex-col gap-1.5">
          <label htmlFor="gate-notes" className="text-[11.5px] font-medium text-foreground">
            Notes (optional)
          </label>
          <Textarea
            id="gate-notes"
            data-testid="gate-field-notes"
            disabled={busy || localBusy}
            value={typeof values.notes === "string" ? values.notes : ""}
            onChange={(event) =>
              setValues((current) => ({
                ...current,
                notes: event.target.value,
              }))
            }
            className="text-[12px]"
          />
        </div>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {localBusy ? "Submitting decision…" : ""}
      </p>
      {error !== "" ? (
        <p
          role="alert"
          data-testid="gate-error"
          className="mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11.5px] text-destructive"
        >
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {gate.actions.map((action) => (
          <Button
            key={action.id}
            type="button"
            size="sm"
            variant={action.kind === "primary" ? "default" : action.kind === "danger" ? "destructive" : "outline"}
            disabled={busy || localBusy}
            onClick={() => void submit(action.id)}
            data-testid={`gate-action-${action.id}`}
          >
            {localBusy && submittingAction === action.id ? `${action.label}…` : action.label}
          </Button>
        ))}
      </div>
    </section>
  );
}

function artifactDataUrl(mediaType: string, base64: string): string | null {
  if (!mediaType.startsWith("image/")) return null;
  return `data:${mediaType};base64,${base64}`;
}

function prettyText(mediaType: string, text: string): string {
  if (mediaType !== "application/json") return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

const ArtifactPreview = observer(function ArtifactPreview({
  runId,
  record,
  isOutput = false,
}: {
  runId: string;
  record: ArtifactRecordT;
  isOutput?: boolean;
}) {
  const artifact = workflowStore.artifact(runId, record.name);
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saved" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );
  const onSave = async (): Promise<void> => {
    const result = await workflowStore.exportArtifact(runId, record.name);
    setSaveState(result === "saved" ? "saved" : result === "failed" ? "failed" : "idle");
  };
  const onPreview = (): void => {
    void workflowStore.loadArtifact(runId, record.name, artifact !== undefined);
  };
  const copyText = async (): Promise<void> => {
    if (artifact === undefined || artifact === "loading" || "error" in artifact || artifact.text === undefined) return;
    try {
      await navigator.clipboard.writeText(prettyText(artifact.mediaType, artifact.text));
      setCopied(true);
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        setCopied(false);
      }, 1500);
    } catch {
      setCopied(false);
    }
  };
  const canCopy =
    artifact !== undefined && artifact !== "loading" && !("error" in artifact) && artifact.text !== undefined;
  return (
    <article
      data-testid={`artifact-${record.name}`}
      className="rounded-xl border border-border bg-card p-3 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-semibold text-foreground">{record.name}</span>
        {isOutput ? <Badge className="text-[10px]">output</Badge> : null}
        <Badge variant="outline" className="text-[10px] font-normal">
          {record.mediaType}
        </Badge>
        <span className="text-[10.5px] text-muted-foreground">{record.bytes.toLocaleString()} bytes</span>
        <span className="truncate font-mono text-[10px] text-muted-foreground" title={record.sha256}>
          {record.sha256.slice(0, 18)}…
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="ml-auto"
          onClick={onPreview}
          data-testid={`artifact-open-${record.name}`}
          aria-label={`Preview artifact ${record.name}`}
        >
          {artifact === "loading" ? "Loading…" : artifact === undefined ? "Preview" : "Reload"}
        </Button>
        {canCopy ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => void copyText()}
            data-testid={`artifact-copy-${record.name}`}
            aria-label={`Copy artifact ${record.name}`}
          >
            {copied ? "Copied" : "Copy"}
          </Button>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => void onSave()}
          data-testid={`artifact-save-${record.name}`}
          aria-label={`Save artifact ${record.name}`}
        >
          {saveState === "saved" ? "Saved" : saveState === "failed" ? "Save failed" : "Save…"}
        </Button>
      </div>
      {artifact !== undefined && artifact !== "loading" ? (
        <div className="mt-2" data-testid="artifact-content">
          {"error" in artifact ? (
            <p className="text-[11.5px] text-destructive">{artifact.error}</p>
          ) : artifact.base64 !== undefined && artifactDataUrl(artifact.mediaType, artifact.base64) !== null ? (
            <img
              alt={`${artifact.name} preview`}
              src={artifactDataUrl(artifact.mediaType, artifact.base64) as string}
              className="max-h-72 max-w-full rounded-md border border-border object-contain"
            />
          ) : artifact.text !== undefined ? (
            <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-code p-2.5 font-mono text-[11px] leading-relaxed text-foreground whitespace-pre-wrap">
              {prettyText(artifact.mediaType, artifact.text)}
            </pre>
          ) : artifact.base64 !== undefined ? (
            <p className="text-[11.5px] text-muted-foreground">
              Binary {artifact.mediaType} artifact ({artifact.bytes.toLocaleString()} bytes). Inline preview is not
              available.
            </p>
          ) : (
            <p className="text-[11.5px] text-muted-foreground">This artifact is too large to preview inline.</p>
          )}
        </div>
      ) : null}
    </article>
  );
});

function eventLine(event: WorkflowRunEventT): string {
  switch (event.type) {
    case "run.started":
      return event.resumed === true ? "Run resumed" : "Run started";
    case "step.ready":
      return `${event.stepId} ready`;
    case "step.started":
      return `${event.stepId} started (attempt ${event.attempt})`;
    case "step.output":
      return `${event.stepId} produced ${event.artifact.name}`;
    case "step.check":
      return `${event.stepId} check ${event.check.id}: ${event.check.status}`;
    case "step.retry":
      return `${event.stepId} retrying (attempt ${event.attempt}): ${event.reason}`;
    case "step.done":
      return `${event.stepId} done`;
    case "step.failed":
      return `${event.stepId} failed: ${event.error.message}`;
    case "step.skipped":
      return `${event.stepId} skipped`;
    case "gate.opened":
      return `Gate opened: ${event.title}`;
    case "gate.submitted":
      return `Gate submitted: ${event.action}`;
    case "run.done":
      return "Run done";
    case "run.failed":
      return `Run failed: ${event.error.message}`;
    case "run.cancelled":
      return "Run cancelled";
    default:
      return (event as { type: string }).type;
  }
}

const STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Needs your decision",
  interrupted: "Interrupted",
  failed: "Failed",
  cancelled: "Stopped",
  done: "Completed",
};

function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

function RunStatusChip({ status }: { status: string }) {
  const tone =
    status === "done"
      ? "border-status-green/40 bg-status-green/10 text-status-green"
      : status === "failed" || status === "cancelled"
        ? "border-destructive/40 bg-destructive/10 text-destructive"
        : status === "waiting"
          ? "border-status-orange/40 bg-status-orange/10 text-status-orange"
          : status === "running" || status === "checking"
            ? "border-accent-ink/30 bg-accent-soft text-accent-ink"
            : "border-border text-muted-foreground";
  return (
    <Badge variant="outline" className={cn("text-[10px]", tone)}>
      {statusLabel(status)}
    </Badge>
  );
}

function StepChecklist({ manifest }: { manifest: WorkflowRunManifestT }) {
  const entry = workflowStore.activeEntry;
  const order = entry?.steps.map((step) => step.id) ?? Object.keys(manifest.steps);
  const steps = order.filter((id) => manifest.steps[id] !== undefined);
  return (
    <ol className="flex flex-col gap-1.5" data-testid="run-steps">
      {steps.map((id, index) => {
        const record = manifest.steps[id];
        const info = entry?.steps.find((step) => step.id === id);
        if (record === undefined) return null;
        return (
          <li
            key={id}
            data-testid={`run-step-${id}`}
            data-status={record.status}
            className={cn(
              "flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2",
              record.status === "running" || record.status === "checking"
                ? "border-accent-ink/35 bg-accent-soft/25"
                : "border-border",
            )}
          >
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-medium",
                record.status === "done"
                  ? "border-status-green/50 bg-status-green/10 text-status-green"
                  : record.status === "failed"
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : "border-border text-muted-foreground",
              )}
            >
              {record.status === "done" ? "✓" : record.status === "failed" ? "!" : index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[12px] font-medium text-foreground">{info?.title ?? id}</span>
                {info !== undefined ? (
                  <span className="rounded-md border border-border bg-secondary/50 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {info.type}
                  </span>
                ) : null}
              </div>
              {record.error !== undefined ? (
                <p className="mt-0.5 truncate text-[11px] text-destructive" title={record.error.message}>
                  {record.error.message}
                </p>
              ) : null}
            </div>
            <span
              className={cn(
                "text-[11px]",
                record.status === "running" || record.status === "checking"
                  ? "animate-pulse text-accent-ink"
                  : record.status === "done"
                    ? "text-status-green"
                    : record.status === "failed"
                      ? "text-destructive"
                      : "text-muted-foreground",
              )}
              title={statusLabel(record.status)}
            >
              {statusLabel(record.status)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export const RunWizard = observer(function RunWizard({
  entry,
  onBack,
}: {
  entry: WorkflowCatalogEntryT;
  onBack: () => void;
}) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [invalidField, setInvalidField] = useState("");
  const [setupConsent, setSetupConsent] = useState(false);
  const [missingHarnesses, setMissingHarnesses] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    void window.ultra?.config
      ?.liveConfig?.()
      .then((config) => {
        if (!live) return;
        if (entry.requiresHarnesses.length === 0) {
          setMissingHarnesses([]);
          return;
        }
        const found = config.harnesses;
        const missing =
          found === undefined
            ? config.available
              ? []
              : [...entry.requiresHarnesses]
            : entry.requiresHarnesses.filter(
                (agent) => !found.some((harness) => harness.agent === agent && harness.found),
              );
        setMissingHarnesses(missing);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [entry.id, entry.version, entry.requiresHarnesses.join(",")]);

  const setInput = (name: string, value: string): void => {
    setInputs((current) => ({ ...current, [name]: value }));
  };

  const start = async (): Promise<void> => {
    for (const decl of entry.inputs) {
      if (decl.required !== false && (inputs[decl.name] ?? "").trim() === "") {
        setInvalidField(decl.name);
        setError(`${decl.name} is required.`);
        document.getElementById(`runner-input-${decl.name}`)?.focus();
        return;
      }
    }
    if (entry.setup.length > 0 && !setupConsent) {
      setError("Approve the setup commands before starting.");
      document.getElementById("runner-setup-consent")?.focus();
      return;
    }
    setInvalidField("");
    setError("");
    const cleaned: Record<string, string> = {};
    for (const [key, value] of Object.entries(inputs)) if (value !== "") cleaned[key] = value;
    await workflowStore.start(
      entry.id,
      entry.version,
      cleaned,
      undefined,
      entry.setup.length > 0 ? setupConsent : undefined,
    );
  };

  return (
    <div data-testid="runner-wizard" className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-5">
      <header className="flex items-start justify-between gap-3">
        <div>
          <Button type="button" variant="ghost" size="xs" className="mb-1 -ml-2" onClick={onBack}>
            ← Back
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[18px] font-semibold tracking-tight text-foreground">{entry.name}</h1>
            <Badge variant="outline" className="text-[10px]">
              {entry.domain}
            </Badge>
            {entry.bundled ? (
              <Badge className="text-[10px]" title="First-party workflow bundled with Ultra">
                Bundled
              </Badge>
            ) : entry.verified ? (
              <Badge className="text-[10px]" title="Signed by a trusted publisher key">
                Trusted publisher
              </Badge>
            ) : entry.installed ? (
              <Badge
                variant="outline"
                className="border-accent-ink/30 bg-accent-soft text-[10px] text-accent-ink"
                title="Local package installed from a folder or release"
              >
                Local package
              </Badge>
            ) : (
              <Badge variant="outline" className="text-[10px]" title="Local or untrusted package">
                Unverified
              </Badge>
            )}
          </div>
          <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-muted-foreground">{entry.description}</p>
        </div>
      </header>

      <section className="rounded-xl border border-border bg-card p-4 shadow-card">
        <h2 className="text-[12.5px] font-semibold text-foreground">Plan</h2>
        <ol className="mt-2.5 flex flex-col gap-2">
          {entry.steps.map((step, index) => (
            <li key={step.id} className="flex items-center gap-2.5 text-[12px]">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/50 font-mono text-[10px] text-muted-foreground">
                {index + 1}
              </span>
              <span className="font-medium text-foreground">{step.title}</span>
              <span className="rounded-md border border-border bg-secondary/50 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {step.type}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="rounded-xl border border-border bg-card p-4 shadow-card">
        <h2 className="text-[12.5px] font-semibold text-foreground">Permissions</h2>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[
            ...(entry.capabilities.fs?.read ?? []).map((p) => `Read: ${p}`),
            ...(entry.capabilities.fs?.write ?? []).map((p) => `Write: ${p}`),
            ...(entry.capabilities.net ?? []).map((p) => `Network: ${p}`),
            ...(entry.capabilities.exec ?? []).map((p) => `Exec: ${p}`),
            ...(entry.capabilities.secrets ?? []).map((p) => `Secret: ${p}`),
            ...((entry.capabilities.ui?.windows ?? 0) > 0 ? [`UI windows: ${entry.capabilities.ui?.windows}`] : []),
            ...entry.setup.map((step) => `Setup: ${step.title}`),
            ...entry.packageTools.map((tool) => `Package tool: ${tool}`),
          ].map((label) => (
            <span
              key={label}
              className="rounded-md border border-border bg-secondary/60 px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
            >
              {label}
            </span>
          ))}
        </div>
        {entry.setup.length > 0 ? (
          <div className="mt-3 rounded-lg border border-border bg-secondary/40 p-2.5">
            <p className="text-[11.5px] font-medium text-foreground">Setup commands</p>
            <ul className="mt-1 flex flex-col gap-1 font-mono text-[11px] text-muted-foreground">
              {entry.setup.map((step) => (
                <li key={step.id}>
                  {[step.run, ...step.args].join(" ")}
                  {step.check !== undefined ? (
                    <span className="block text-[10px] text-muted-foreground">skip if already done: {step.check}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            <label className="mt-2 flex items-start gap-2 text-[11.5px]">
              <input
                type="checkbox"
                checked={setupConsent}
                onChange={(event) => setSetupConsent(event.target.checked)}
                data-testid="runner-setup-consent"
                className="mt-0.5 size-3.5 accent-[var(--accent-ink)]"
              />
              <span>I approve running these setup commands on this machine.</span>
            </label>
          </div>
        ) : null}
      </section>

      {missingHarnesses.length > 0 ? (
        <p
          role="status"
          data-testid="runner-harness-warning"
          className="rounded-lg border border-status-orange/40 bg-status-orange/10 px-3 py-2 text-[12px] leading-relaxed text-foreground"
        >
          Missing harness{missingHarnesses.length > 1 ? "es" : ""}: {missingHarnesses.join(", ")}. Install one on your
          PATH (or configure it in the app) before a live run.
        </p>
      ) : null}

      <section className="rounded-xl border border-border bg-card p-4 shadow-card">
        <h2 className="text-[12.5px] font-semibold text-foreground">Inputs</h2>
        {entry.inputs.length === 0 ? (
          <p className="mt-2 text-[12px] text-muted-foreground">This workflow needs no inputs.</p>
        ) : (
          <div className="mt-3 flex flex-col gap-3.5">
            {entry.inputs.map((decl: ArtifactDeclT) => {
              const id = `runner-input-${decl.name}`;
              const useTextarea =
                decl.mediaType === "application/json" || decl.mediaType === "text/markdown" || decl.name === "text";
              const invalid = invalidField === decl.name;
              const required = decl.required !== false;
              return (
                <div key={decl.name} className="flex flex-col gap-1.5">
                  <label htmlFor={id} className="flex items-center gap-2 text-[11.5px] font-medium text-foreground">
                    <span>{decl.name}</span>
                    <span className="font-normal text-muted-foreground">{decl.mediaType}</span>
                    {required ? (
                      <span aria-hidden className="text-destructive">
                        *
                      </span>
                    ) : null}
                    {required ? <span className="sr-only">(required)</span> : null}
                  </label>
                  {useTextarea ? (
                    <Textarea
                      id={id}
                      data-testid={id}
                      required={required}
                      aria-required={required}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? "wizard-error" : undefined}
                      value={inputs[decl.name] ?? ""}
                      onChange={(event) => {
                        setInput(decl.name, event.target.value);
                        if (invalid) setInvalidField("");
                      }}
                      placeholder={`Enter ${decl.name}…`}
                      className="min-h-24 text-[12px]"
                    />
                  ) : (
                    <Input
                      id={id}
                      data-testid={id}
                      required={required}
                      aria-required={required}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? "wizard-error" : undefined}
                      value={inputs[decl.name] ?? ""}
                      onChange={(event) => {
                        setInput(decl.name, event.target.value);
                        if (invalid) setInvalidField("");
                      }}
                      placeholder={`Enter ${decl.name}…`}
                      className="h-8 text-[12px]"
                    />
                  )}
                  {decl.mediaType === "application/json" ? (
                    <span className="text-[10.5px] text-muted-foreground">
                      JSON text passed to the workflow as one artifact.
                    </span>
                  ) : useTextarea ? (
                    <span className="text-[10.5px] text-muted-foreground">
                      Plain text passed to the workflow as one artifact.
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {error !== "" ? (
          <p
            id="wizard-error"
            role="alert"
            data-testid="wizard-error"
            className="mt-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11.5px] text-destructive"
          >
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={
              workflowStore.starting ||
              (entry.setup.length > 0 && !setupConsent) ||
              (missingHarnesses.length > 0 && window.ultra?.flags.test !== true)
            }
            onClick={() => void start()}
            data-testid="runner-start"
          >
            {workflowStore.starting ? "Starting…" : "Start run"}
          </Button>
          <span className="text-[11px] text-muted-foreground">
            {entry.setup.length > 0 && !setupConsent
              ? "Approve the setup commands above to enable Start."
              : "You can stop or approve gates while it runs."}
          </span>
        </div>
      </section>
    </div>
  );
});

export const RunDetail = observer(function RunDetail({ onBackToLibrary }: { onBackToLibrary?: () => void }) {
  const manifest = workflowStore.activeManifest;
  const activeView = workflowStore.activeView;
  if (manifest === null) {
    return (
      <div
        data-testid="runner-run"
        className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-muted-foreground"
      >
        <span>
          {workflowStore.activeRunId === null
            ? "Choose a workflow to run."
            : workflowStore.lastError !== ""
              ? workflowStore.lastError
              : "Loading run…"}
        </span>
        {workflowStore.lastError !== "" && workflowStore.activeRunId !== null ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              workflowStore.closeRun();
              onBackToLibrary?.();
            }}
          >
            Back to library
          </Button>
        ) : null}
      </div>
    );
  }
  const entry = workflowStore.activeEntry;
  const artifacts = runArtifacts(manifest);
  const outputs = new Set(manifest.outputs.map((record) => record.name));
  const running = manifest.status === "running" || manifest.status === "queued";
  const stoppable = running || manifest.status === "waiting";
  const events = activeView?.events ?? [];

  return (
    <div data-testid="runner-run" className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-5 py-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[18px] font-semibold tracking-tight text-foreground">
              {entry?.name ?? manifest.workflow.id}
            </h1>
            <RunStatusChip status={manifest.status} />
            {manifest.pendingGate !== undefined ? (
              <Badge
                variant="outline"
                className="border-status-orange/40 bg-status-orange/10 text-[10px] text-status-orange"
              >
                Needs your decision
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 font-mono text-[11px] text-muted-foreground">
            {manifest.workflow.id}@{manifest.workflow.version} · {manifest.runId}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {stoppable ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={workflowStore.canceling}
              onClick={() => void workflowStore.cancelActive()}
              data-testid="runner-cancel"
            >
              {workflowStore.canceling ? "Stopping…" : manifest.status === "waiting" ? "Cancel run" : "Stop run"}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              workflowStore.closeRun();
              onBackToLibrary?.();
            }}
            data-testid="runner-close-run"
          >
            Back to library
          </Button>
        </div>
      </header>

      {manifest.error !== undefined ? (
        <div
          role="alert"
          data-testid="run-error"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
        >
          <span className="font-mono text-[11px]">{manifest.error.code}</span> · {manifest.error.message}
        </div>
      ) : null}
      {manifest.status === "interrupted" ? (
        <p
          role="status"
          data-testid="run-interrupted"
          className="rounded-lg border border-status-orange/40 bg-status-orange/10 px-3 py-2 text-[12px] leading-relaxed text-foreground"
        >
          This run was interrupted when the app closed. Start the workflow again to run it from the beginning.
        </p>
      ) : null}
      {manifest.status === "cancelled" ? (
        <p
          role="status"
          data-testid="run-cancelled"
          className="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground"
        >
          This run was stopped. Artifacts produced before stopping are kept below.
        </p>
      ) : null}

      <StepChecklist manifest={manifest} />

      {manifest.pendingGate !== undefined ? (
        <GateDecision
          key={`${manifest.runId}:${manifest.pendingGate.stepId}:${manifest.pendingGate.openedAt}`}
          manifest={manifest}
          busy={workflowStore.starting}
        />
      ) : null}

      {manifest.pendingGate !== undefined && manifest.pendingGate.inputs.length > 0 ? (
        <section>
          <h2 className="mb-2 text-[12.5px] font-semibold text-foreground">Context for this decision</h2>
          <div className="flex flex-col gap-2">
            {artifacts
              .filter((record) => manifest.pendingGate?.inputs.includes(record.name))
              .map((record) => (
                <ArtifactPreview key={record.name} runId={manifest.runId} record={record} />
              ))}
          </div>
        </section>
      ) : null}

      <section>
        <h2 className="mb-2 text-[12.5px] font-semibold text-foreground">
          {manifest.status === "done" ? "Outputs" : "Artifacts"}
        </h2>
        {artifacts.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-[12px] text-muted-foreground">
            Artifacts appear as steps finish.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {artifacts.map((record) => (
              <ArtifactPreview
                key={`${record.stepId}:${record.name}`}
                runId={manifest.runId}
                record={record}
                isOutput={outputs.has(record.name) && manifest.status === "done"}
              />
            ))}
          </div>
        )}
      </section>

      <details className="rounded-xl border border-border bg-card p-3 shadow-card">
        <summary className="cursor-pointer text-[12px] font-semibold text-foreground">
          Run log <span className="font-normal text-muted-foreground">({events.length})</span>
        </summary>
        <ol
          className="mt-2 flex max-h-56 flex-col gap-1 overflow-auto font-mono text-[10.5px] text-muted-foreground"
          data-testid="run-events"
        >
          {events.slice(-80).map((event) => (
            <li key={event.seq}>
              <span className="mr-2 inline-block w-6 text-right opacity-60">{event.seq}</span>
              {eventLine(event)}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
});
