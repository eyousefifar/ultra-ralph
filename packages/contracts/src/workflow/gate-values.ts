import type { FormFieldT } from "../contracts/workflow";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Server-side validation of gate form values. The renderer validates too, but
 * main owns the submission boundary and must not trust the renderer.
 */
export function gateValuesIssues(fields: readonly FormFieldT[], values: unknown): string[] {
  const issues: string[] = [];
  if (!isRecord(values)) return ["values must be an object"];
  const known = new Set(fields.map((field) => field.id));
  for (const key of Object.keys(values)) {
    if (!known.has(key)) issues.push(`unknown field ${key}`);
  }
  for (const field of fields) {
    const has = Object.prototype.hasOwnProperty.call(values, field.id);
    const value = has ? values[field.id] : undefined;
    const present = has && value !== undefined && value !== null && value !== "";
    if (field.required === true && !present) {
      issues.push(`${field.id} is required`);
      continue;
    }
    if (!present || value === undefined) continue;
    if (field.kind === "text" || field.kind === "textarea") {
      if (typeof value !== "string") {
        issues.push(`${field.id} must be a string`);
      } else {
        if (field.maxLength !== undefined && value.length > field.maxLength) {
          issues.push(`${field.id} is longer than ${field.maxLength} characters`);
        }
      }
      continue;
    }
    if (field.kind === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) issues.push(`${field.id} must be a number`);
      continue;
    }
    if (field.kind === "boolean") {
      if (typeof value !== "boolean") issues.push(`${field.id} must be true or false`);
      continue;
    }
    if (field.kind === "select") {
      if (typeof value !== "string") {
        issues.push(`${field.id} must be a string`);
      } else if ((field.options ?? []).length > 0 && !(field.options ?? []).some((option) => option.value === value)) {
        issues.push(`${field.id} is not an offered option`);
      }
      continue;
    }
    if (field.kind === "color") {
      if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value))
        issues.push(`${field.id} must be a #rrggbb color`);
      continue;
    }
    if (field.kind === "file" || field.kind === "image") {
      if (
        !isRecord(value) ||
        typeof value.base64 !== "string" ||
        typeof value.name !== "string" ||
        value.name.length === 0 ||
        value.name.length > 255 ||
        value.base64.length === 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(value.base64)
      ) {
        issues.push(`${field.id} must be an uploaded file`);
      } else if (value.base64.length > 4_000_000) {
        issues.push(`${field.id} file is too large`);
      }
      continue;
    }
  }
  return issues;
}
