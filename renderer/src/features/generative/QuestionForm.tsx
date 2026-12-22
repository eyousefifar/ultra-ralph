import * as React from "react";
import { useEffect, useId, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import type { QuestionFieldT } from "@shared/contracts/generative-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/* Types & constants                                                          */
/* -------------------------------------------------------------------------- */

export type QuestionValueMap = Record<string, unknown>;
export type QuestionErrors = Record<string, string>;

export type FileAnswer = {
  name: string;
  size: number;
  type: string;
  base64: string;
};

export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_IMAGE_TYPE = /^image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml|x-icon|tiff)$/i;
const SAFE_BASE64 = /^[A-Za-z0-9+/=\s]+$/;

const CONTROL_CLASS =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-[13px] text-foreground shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30";

const CHECKBOX_CLASS =
  "size-4 shrink-0 rounded border-input focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50";

const CHECKBOX_STYLE: React.CSSProperties = {
  accentColor: "var(--accent-ink)",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFileAnswer(value: unknown): value is FileAnswer {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.size === "number" &&
    typeof value.type === "string" &&
    typeof value.base64 === "string"
  );
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function safeFilePreview(answer: FileAnswer): string | null {
  if (!answer.type.startsWith("image/")) return null;
  if (!SAFE_IMAGE_TYPE.test(answer.type)) return null;
  const compact = answer.base64.replace(/\s+/g, "");
  if (!compact || !SAFE_BASE64.test(compact)) return null;
  return `data:${answer.type};base64,${compact}`;
}

/* -------------------------------------------------------------------------- */
/* Normalization & validation                                                 */
/* -------------------------------------------------------------------------- */

function blankFieldValue(field: QuestionFieldT): unknown {
  switch (field.kind) {
    case "boolean":
    case "confirm":
      return false;
    case "multiselect":
      return [];
    case "color":
      return "#000000";
    case "file":
    case "image":
      return null;
    case "number":
      return "";
    default:
      return "";
  }
}

/** Coerce a raw/default/initial value into the typed value for a field kind. */
export function normalizeFieldValue(field: QuestionFieldT, raw: unknown): unknown {
  if (raw === undefined || raw === null) return blankFieldValue(field);
  switch (field.kind) {
    case "text":
    case "textarea":
    case "path":
    case "date":
    case "select":
      if (typeof raw === "string") return raw;
      if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
      return "";
    case "number": {
      if (typeof raw === "number") return Number.isFinite(raw) ? raw : "";
      if (typeof raw === "string" && raw.trim() !== "") {
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : "";
      }
      return "";
    }
    case "boolean":
    case "confirm":
      if (typeof raw === "boolean") return raw;
      if (raw === "true") return true;
      if (raw === "false") return false;
      return Boolean(raw);
    case "multiselect":
      if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
      return [];
    case "color":
      return typeof raw === "string" && HEX_COLOR.test(raw.trim()) ? raw.trim() : "#000000";
    case "file":
    case "image":
      return isFileAnswer(raw) ? { name: raw.name, size: raw.size, type: raw.type, base64: raw.base64 } : null;
    default:
      return "";
  }
}

/** Build the full typed value map for `fields` from defaults + overrides. */
export function normalizeQuestionValues(
  fields: readonly QuestionFieldT[],
  initialValues?: Record<string, unknown>,
): QuestionValueMap {
  const result: QuestionValueMap = {};
  if (!Array.isArray(fields)) return result;
  for (const field of fields) {
    if (!field || typeof field !== "object" || typeof field.id !== "string") continue;
    const hasInitial =
      initialValues !== undefined &&
      initialValues !== null &&
      Object.prototype.hasOwnProperty.call(initialValues, field.id) &&
      initialValues[field.id] !== undefined;
    const raw = hasInitial ? initialValues[field.id] : field.defaultValue;
    result[field.id] = raw === undefined || raw === null ? blankFieldValue(field) : normalizeFieldValue(field, raw);
  }
  return result;
}

function validateField(field: QuestionFieldT, raw: unknown): string | null {
  const required = field.required === true;
  const requiredMessage = `${field.label} is required.`;

  switch (field.kind) {
    case "text":
    case "textarea":
    case "path": {
      const text =
        typeof raw === "string" ? raw : typeof raw === "number" || typeof raw === "boolean" ? String(raw) : "";
      if (required && text.trim() === "") return requiredMessage;
      if (field.maxLength !== undefined && text.length > field.maxLength) {
        return `Must be ${field.maxLength} characters or fewer.`;
      }
      return null;
    }
    case "number": {
      if (raw === "" || raw === undefined || raw === null) return required ? requiredMessage : null;
      const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
      if (!Number.isFinite(num)) return "Enter a valid number.";
      if (field.min !== undefined && num < field.min) return `Must be at least ${field.min}.`;
      if (field.max !== undefined && num > field.max) return `Must be at most ${field.max}.`;
      return null;
    }
    case "boolean":
      return null;
    case "confirm": {
      const checked = raw === true || raw === "true";
      if (required && !checked) return `Please confirm "${field.label}".`;
      return null;
    }
    case "select": {
      const text = typeof raw === "string" ? raw : raw === null || raw === undefined ? "" : String(raw);
      if (required && text.trim() === "") return requiredMessage;
      const options = field.options ?? [];
      if (text !== "" && options.length > 0 && !options.some((option) => option.value === text)) {
        return "Choose a valid option.";
      }
      return null;
    }
    case "multiselect": {
      const selected = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
      if (required && selected.length === 0) return requiredMessage;
      const options = field.options ?? [];
      if (options.length > 0 && selected.some((value) => !options.some((option) => option.value === value))) {
        return "Choose a valid option.";
      }
      return null;
    }
    case "file":
    case "image": {
      if (!isFileAnswer(raw)) return required ? requiredMessage : null;
      if (raw.size > MAX_FILE_BYTES) return "File exceeds the 2 MB limit.";
      return null;
    }
    case "color": {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (text === "") return required ? requiredMessage : null;
      if (!HEX_COLOR.test(text)) return "Enter a valid hex color.";
      return null;
    }
    case "date": {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (text === "") return required ? requiredMessage : null;
      if (!ISO_DATE.test(text)) return "Enter a valid date.";
      return null;
    }
    default:
      return null;
  }
}

/** Validate every field; returns a map of field id -> error message. */
export function validateQuestionValues(fields: readonly QuestionFieldT[], values: QuestionValueMap): QuestionErrors {
  const errors: QuestionErrors = {};
  if (!Array.isArray(fields)) return errors;
  const source = isRecord(values) ? values : {};
  for (const field of fields) {
    if (!field || typeof field !== "object" || typeof field.id !== "string") continue;
    const error = validateField(field, source[field.id]);
    if (error) errors[field.id] = error;
  }
  return errors;
}

/* -------------------------------------------------------------------------- */
/* Field control                                                              */
/* -------------------------------------------------------------------------- */

export type FieldControlProps = {
  field: QuestionFieldT;
  value: unknown;
  error?: string;
  disabled?: boolean;
  /** Prefix used with the field id to build a DOM id. */
  idPrefix: string;
  onChange: (fieldId: string, value: unknown) => void;
};

export function FieldControl({ field, value, error, disabled = false, idPrefix, onChange }: FieldControlProps) {
  const [reading, setReading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const fieldDomId = `${idPrefix}-${field.id}`;
  const helpId = field.help ? `${fieldDomId}-help` : undefined;
  const errorId = `${fieldDomId}-error`;
  const displayError = localError ?? error;
  const invalid = Boolean(displayError);
  const describedBy = [helpId, displayError ? errorId : undefined].filter(Boolean).join(" ") || undefined;

  const handleFile = (file: File | undefined) => {
    setLocalError(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setLocalError(`File is too large (${formatBytes(file.size)}). Maximum size is 2 MB.`);
      return;
    }
    setReading(true);
    try {
      const reader = new FileReader();
      reader.onload = (event) => {
        setReading(false);
        const target = event?.target as { result?: unknown } | null | undefined;
        const raw =
          typeof target?.result === "string" ? target.result : typeof reader.result === "string" ? reader.result : "";
        const comma = raw.indexOf(",");
        const base64 = comma >= 0 ? raw.slice(comma + 1) : "";
        if (!base64) {
          setLocalError("Could not read the selected file.");
          return;
        }
        const answer: FileAnswer = {
          name: file.name,
          size: file.size,
          type: file.type || "application/octet-stream",
          base64,
        };
        onChange(field.id, answer);
      };
      reader.onerror = () => {
        setReading(false);
        setLocalError("Could not read the selected file.");
      };
      reader.readAsDataURL(file);
    } catch {
      setReading(false);
      setLocalError("Could not read the selected file.");
    }
  };

  const helpNode = field.help ? (
    <p id={helpId} className="text-[12px] leading-snug text-muted-foreground">
      {field.help}
    </p>
  ) : null;

  const errorNode = displayError ? (
    <p
      id={errorId}
      role="alert"
      data-testid={`field-error-${field.id}`}
      className="text-[12px] leading-snug text-destructive"
    >
      {displayError}
    </p>
  ) : null;

  if (field.kind === "boolean" || field.kind === "confirm") {
    const checked = value === true;
    return (
      <div className="flex flex-col gap-1.5" data-field-id={field.id}>
        <div
          className={cn(
            "flex items-start gap-2.5 rounded-md border bg-background/40 px-3 py-2.5 transition-colors",
            invalid ? "border-destructive/60" : "border-border",
            disabled ? "opacity-60" : "",
          )}
        >
          <input
            id={fieldDomId}
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={(event) => onChange(field.id, event.target.checked)}
            aria-invalid={invalid || undefined}
            aria-required={field.required || undefined}
            aria-describedby={describedBy}
            className={cn(CHECKBOX_CLASS, "mt-0.5")}
            style={CHECKBOX_STYLE}
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label htmlFor={fieldDomId} className="cursor-pointer text-[13px] leading-snug font-medium">
              {field.label}
            </Label>
            {field.required ? (
              <span className="text-[11px] text-muted-foreground">
                {field.kind === "confirm" ? "Confirmation required" : "Required"}
              </span>
            ) : null}
          </div>
        </div>
        {helpNode}
        {errorNode}
      </div>
    );
  }

  if (field.kind === "multiselect") {
    const selected = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const options = field.options ?? [];
    return (
      <fieldset
        className="flex min-w-0 flex-col gap-1.5 border-0 p-0"
        data-field-id={field.id}
        aria-describedby={describedBy}
      >
        <legend className="mb-1 flex w-full items-baseline justify-between gap-2 p-0">
          <span className="text-[13px] font-medium text-foreground">{field.label}</span>
          {field.required ? <span className="text-[11px] font-normal text-muted-foreground">Required</span> : null}
        </legend>
        {options.length === 0 ? (
          <p className="text-[12px] text-muted-foreground">No options available.</p>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            {options.map((option) => {
              const active = selected.includes(option.value);
              return (
                <label
                  key={option.value}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-[12px] transition-colors",
                    active ? "border-accent-ink/40 bg-accent-soft text-foreground" : "border-border bg-background/40",
                    disabled ? "cursor-not-allowed opacity-60" : "hover:bg-accent/60",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={active}
                    disabled={disabled}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...selected, option.value]
                        : selected.filter((item) => item !== option.value);
                      onChange(field.id, next);
                    }}
                    aria-invalid={invalid || undefined}
                    className="size-3.5 shrink-0"
                    style={CHECKBOX_STYLE}
                  />
                  <span className="min-w-0 break-words">{option.label}</span>
                </label>
              );
            })}
          </div>
        )}
        {helpNode}
        {errorNode}
      </fieldset>
    );
  }

  let control: React.ReactNode;
  switch (field.kind) {
    case "textarea": {
      const text = typeof value === "string" ? value : "";
      control = (
        <Textarea
          id={fieldDomId}
          value={text}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={(event) => onChange(field.id, event.target.value)}
          aria-invalid={invalid || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className="min-h-[76px] text-[13px] leading-relaxed"
        />
      );
      break;
    }
    case "number": {
      const text = typeof value === "number" && Number.isFinite(value) ? String(value) : "";
      control = (
        <Input
          id={fieldDomId}
          type="number"
          inputMode="decimal"
          value={text}
          placeholder={field.placeholder}
          min={field.min}
          max={field.max}
          disabled={disabled}
          onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") {
              onChange(field.id, "");
              return;
            }
            const parsed = Number(raw);
            onChange(field.id, Number.isFinite(parsed) ? parsed : "");
          }}
          aria-invalid={invalid || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className="text-[13px] tabular-nums"
        />
      );
      break;
    }
    case "select": {
      const text = typeof value === "string" ? value : "";
      const options = field.options ?? [];
      control = (
        <select
          id={fieldDomId}
          value={text}
          disabled={disabled}
          onChange={(event) => onChange(field.id, event.target.value)}
          aria-invalid={invalid || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className={cn(CONTROL_CLASS, "cursor-pointer appearance-none pr-8")}
        >
          <option value="">{field.placeholder ?? "Select an option…"}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
      break;
    }
    case "color": {
      const text = typeof value === "string" && HEX_COLOR.test(value) ? value : "#000000";
      control = (
        <div className="flex items-center gap-2.5">
          <input
            id={fieldDomId}
            type="color"
            value={text}
            disabled={disabled}
            onChange={(event) => onChange(field.id, event.target.value)}
            aria-invalid={invalid || undefined}
            aria-required={field.required || undefined}
            aria-describedby={describedBy}
            className="h-9 w-12 cursor-pointer rounded-md border border-input bg-transparent p-1 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <span className="font-mono text-[12px] text-muted-foreground">{text}</span>
        </div>
      );
      break;
    }
    case "date": {
      const text = typeof value === "string" ? value : "";
      control = (
        <Input
          id={fieldDomId}
          type="date"
          value={text}
          disabled={disabled}
          onChange={(event) => onChange(field.id, event.target.value)}
          aria-invalid={invalid || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className="text-[13px]"
        />
      );
      break;
    }
    case "file":
    case "image": {
      const answer = isFileAnswer(value) ? value : null;
      const preview = answer && field.kind === "image" ? safeFilePreview(answer) : null;
      control = (
        <div className="flex flex-col gap-2">
          <input
            id={fieldDomId}
            type="file"
            accept={field.kind === "image" ? "image/*" : undefined}
            disabled={disabled || reading}
            onChange={(event) => handleFile(event.currentTarget.files?.[0])}
            aria-invalid={invalid || undefined}
            aria-required={field.required || undefined}
            aria-describedby={describedBy}
            className="block w-full cursor-pointer rounded-md border border-dashed border-input bg-background/40 text-[12px] text-muted-foreground file:mr-3 file:cursor-pointer file:rounded-l-md file:border-0 file:border-r file:border-border file:bg-secondary file:px-3 file:py-2 file:text-[12px] file:font-medium file:text-secondary-foreground hover:file:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
          {reading ? (
            <p className="flex items-center gap-1.5 text-[12px] text-muted-foreground" role="status">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              Reading file…
            </p>
          ) : null}
          {answer ? (
            <div className="flex items-center gap-2.5 rounded-md border border-border bg-secondary/50 px-2.5 py-2">
              {preview ? (
                <img src={preview} alt="" className="size-10 shrink-0 rounded border border-border object-cover" />
              ) : (
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] font-medium text-foreground">{answer.name}</p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {formatBytes(answer.size)} · {answer.type || "unknown type"}
                </p>
              </div>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setLocalError(null);
                  onChange(field.id, null);
                }}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          ) : null}
        </div>
      );
      break;
    }
    case "text":
    case "path":
    default: {
      const text = typeof value === "string" ? value : "";
      control = (
        <Input
          id={fieldDomId}
          type="text"
          value={text}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          disabled={disabled}
          onChange={(event) => onChange(field.id, event.target.value)}
          aria-invalid={invalid || undefined}
          aria-required={field.required || undefined}
          aria-describedby={describedBy}
          className={cn("text-[13px]", field.kind === "path" ? "font-mono text-[12px]" : "")}
        />
      );
      break;
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-field-id={field.id}>
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={fieldDomId} className="text-[13px] font-medium text-foreground">
          {field.label}
        </Label>
        {field.required ? <span className="text-[11px] text-muted-foreground">Required</span> : null}
      </div>
      {control}
      {helpNode}
      {errorNode}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* QuestionForm                                                               */
/* -------------------------------------------------------------------------- */

export type QuestionFormProps = {
  fields: readonly QuestionFieldT[];
  title?: string;
  description?: string;
  submitLabel?: string;
  cancelLabel?: string;
  onSubmit: (values: QuestionValueMap) => void;
  onCancel?: () => void;
  busy?: boolean;
  initialValues?: QuestionValueMap;
};

export function QuestionForm({
  fields,
  title,
  description,
  submitLabel = "Submit",
  cancelLabel = "Cancel",
  onSubmit,
  onCancel,
  busy = false,
  initialValues,
}: QuestionFormProps) {
  const reactId = useId();
  const idPrefix = `qf-${reactId.replace(/:/g, "")}`;
  const [values, setValues] = useState<QuestionValueMap>(() => normalizeQuestionValues(fields, initialValues));
  const [errors, setErrors] = useState<QuestionErrors>({});

  // Merge in fields added after mount without clobbering user edits.
  useEffect(() => {
    setValues((previous) => {
      let merged: QuestionValueMap | null = null;
      const fresh = normalizeQuestionValues(fields, initialValues);
      for (const field of fields) {
        if (!field || typeof field !== "object" || typeof field.id !== "string") continue;
        if (!Object.prototype.hasOwnProperty.call(previous, field.id)) {
          if (!merged) merged = { ...previous };
          merged[field.id] = fresh[field.id];
        }
      }
      return merged ?? previous;
    });
  }, [fields, initialValues]);

  const handleChange = (fieldId: string, value: unknown) => {
    setValues((previous) => ({ ...previous, [fieldId]: value }));
    setErrors((previous) => {
      if (!(fieldId in previous)) return previous;
      const next = { ...previous };
      delete next[fieldId];
      return next;
    });
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const normalized = normalizeQuestionValues(fields, values);
    const nextErrors = validateQuestionValues(fields, normalized);
    setErrors(nextErrors);
    const invalidIds = Object.keys(nextErrors);
    if (invalidIds.length > 0) {
      const first = fields.find((field) => invalidIds.includes(field.id));
      if (first) document.getElementById(`${idPrefix}-${first.id}`)?.focus();
      return;
    }
    setValues(normalized);
    onSubmit(normalized);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-card">
      {title || description ? (
        <div className="flex flex-col gap-1 border-b border-border px-4 py-3.5">
          {title ? (
            <h2 className="text-[14px] leading-tight font-semibold tracking-tight text-foreground">{title}</h2>
          ) : null}
          {description ? <p className="text-[12px] leading-relaxed text-muted-foreground">{description}</p> : null}
        </div>
      ) : null}
      <form
        noValidate
        onSubmit={handleSubmit}
        aria-label={title ?? "Question form"}
        aria-busy={busy || undefined}
        data-testid="question-form"
        className="flex flex-col"
      >
        <div className="flex flex-col gap-4 px-4 py-4">
          {fields.map((field) => (
            <FieldControl
              key={field.id}
              field={field}
              value={values[field.id]}
              error={errors[field.id]}
              disabled={busy}
              idPrefix={idPrefix}
              onChange={handleChange}
            />
          ))}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border bg-secondary/30 px-4 py-3">
          {onCancel ? (
            <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
              {cancelLabel}
            </Button>
          ) : null}
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {submitLabel}
          </Button>
        </div>
      </form>
    </div>
  );
}

export default QuestionForm;
