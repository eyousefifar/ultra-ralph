import type { ConditionT } from "../contracts/workflow";
import { stableJson } from "./hash";

/** Parsed artifact values keyed by artifact name. Text artifacts may be strings. */
export type ArtifactValues = Readonly<Record<string, unknown>>;

function readPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return undefined;
      const index = Number(segment);
      if (index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (current === null || typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function same(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

/**
 * Evaluate one `when` condition against the artifact map. There is no eval and
 * no expression language; unknown or missing values are false.
 */
export function evaluateCondition(condition: ConditionT, artifacts: ArtifactValues): boolean {
  if (!Object.prototype.hasOwnProperty.call(artifacts, condition.artifact)) return false;
  const actual = readPath(artifacts[condition.artifact], condition.path);

  switch (condition.op) {
    case "exists":
      return actual !== undefined;
    case "eq":
      return actual !== undefined && same(actual, condition.value);
    case "ne":
      return actual !== undefined && !same(actual, condition.value);
    case "in":
      return (
        actual !== undefined && Array.isArray(condition.value) && condition.value.some((item) => same(item, actual))
      );
    case "matches": {
      if (actual === undefined || typeof actual !== "string") return false;
      if (typeof condition.value !== "string" || condition.value.length > 500) return false;
      try {
        return new RegExp(condition.value).test(actual);
      } catch {
        return false;
      }
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (typeof actual !== "number" || typeof condition.value !== "number") return false;
      if (condition.op === "gt") return actual > condition.value;
      if (condition.op === "gte") return actual >= condition.value;
      if (condition.op === "lt") return actual < condition.value;
      return actual <= condition.value;
    }
    default:
      return false;
  }
}
