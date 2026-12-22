/**
 * A small JSON Schema subset used by `json-schema` checks. It is deliberately
 * local and dependency-free: the runtime must validate author schemas without
 * adding ajv or treating a schema as a TypeBox type.
 */

export type SchemaValidation = { ok: true } | { ok: false; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveRef(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    if (!isRecord(current)) return undefined;
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    current = current[key];
  }
  return current;
}

function typeMatches(type: string, value: unknown): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isRecord(value);
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  return true;
}

type Visit = (schema: unknown, value: unknown, at: string, depth: number) => boolean;

function createVisitor(root: unknown, out: string[], maxErrors: number): Visit {
  const push = (at: string, message: string): void => {
    if (out.length < maxErrors) out.push(`${at} ${message}`);
  };

  const visit: Visit = (schema, value, at, depth) => {
    if (out.length >= maxErrors || depth > 24) return false;
    if (schema === true || schema === undefined) return true;
    if (schema === false) {
      push(at, "is not allowed");
      return false;
    }
    if (!isRecord(schema)) return true;

    if (typeof schema.$ref === "string") {
      const target = resolveRef(root, schema.$ref);
      if (target === undefined) {
        push(at, `has an unresolved $ref ${schema.$ref}`);
        return false;
      }
      return visit(target, value, at, depth + 1);
    }

    let ok = true;
    const type = schema.type;
    if (typeof type === "string") {
      if (!typeMatches(type, value)) {
        push(at, `must be ${type}`);
        return false;
      }
    } else if (Array.isArray(type)) {
      const names = type.filter((item): item is string => typeof item === "string");
      if (names.length > 0 && !names.some((name) => typeMatches(name, value))) {
        push(at, `must be one of ${names.join(", ")}`);
        return false;
      }
    }

    if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) {
      push(at, `must equal ${JSON.stringify(schema.const)}`);
      ok = false;
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
      push(at, "is not one of the allowed values");
      ok = false;
    }

    if (typeof value === "string") {
      if (typeof schema.minLength === "number" && value.length < schema.minLength) {
        push(at, `is shorter than ${schema.minLength} characters`);
        ok = false;
      }
      if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
        push(at, `is longer than ${schema.maxLength} characters`);
        ok = false;
      }
      if (typeof schema.pattern === "string") {
        try {
          if (!new RegExp(schema.pattern).test(value)) {
            push(at, `does not match ${schema.pattern}`);
            ok = false;
          }
        } catch {
          push(at, "has an invalid pattern in its schema");
          ok = false;
        }
      }
    }

    if (typeof value === "number") {
      if (typeof schema.minimum === "number" && value < schema.minimum) {
        push(at, `is below the minimum ${schema.minimum}`);
        ok = false;
      }
      if (typeof schema.maximum === "number" && value > schema.maximum) {
        push(at, `is above the maximum ${schema.maximum}`);
        ok = false;
      }
      if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
        push(at, `must be greater than ${schema.exclusiveMinimum}`);
        ok = false;
      }
      if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
        push(at, `must be less than ${schema.exclusiveMaximum}`);
        ok = false;
      }
      if (typeof schema.multipleOf === "number" && schema.multipleOf > 0 && value % schema.multipleOf !== 0) {
        push(at, `is not a multiple of ${schema.multipleOf}`);
        ok = false;
      }
    }

    if (Array.isArray(value)) {
      if (typeof schema.minItems === "number" && value.length < schema.minItems) {
        push(at, `has fewer than ${schema.minItems} items`);
        ok = false;
      }
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
        push(at, `has more than ${schema.maxItems} items`);
        ok = false;
      }
      if (schema.uniqueItems === true) {
        const seen = new Set(value.map((item) => JSON.stringify(item)));
        if (seen.size !== value.length) {
          push(at, "has duplicate items");
          ok = false;
        }
      }
      if (isRecord(schema.items) || schema.items === true || schema.items === false) {
        value.forEach((item, index) => {
          if (!visit(schema.items, item, `${at}[${index}]`, depth + 1)) ok = false;
        });
      } else if (Array.isArray(schema.items)) {
        schema.items.forEach((item, index) => {
          if (index >= value.length) return;
          if (!visit(item, value[index], `${at}[${index}]`, depth + 1)) ok = false;
        });
      }
    }

    if (isRecord(value)) {
      const required = Array.isArray(schema.required)
        ? schema.required.filter((name): name is string => typeof name === "string")
        : [];
      for (const name of required) {
        if (!(name in value)) {
          push(at, `is missing required property ${name}`);
          ok = false;
        }
      }
      const properties = isRecord(schema.properties) ? schema.properties : {};
      for (const [name, child] of Object.entries(properties)) {
        if (!(name in value)) continue;
        if (!visit(child, value[name], `${at}.${name}`, depth + 1)) ok = false;
      }
      const extra = Object.keys(value).filter((name) => !(name in properties));
      if (schema.additionalProperties === false && extra.length > 0) {
        push(at, `has unexpected property ${extra[0] as string}`);
        ok = false;
      } else if (isRecord(schema.additionalProperties)) {
        for (const name of extra) {
          if (!visit(schema.additionalProperties, value[name], `${at}.${name}`, depth + 1)) ok = false;
        }
      }
    }

    if (Array.isArray(schema.allOf)) {
      for (const child of schema.allOf) if (!visit(child, value, at, depth + 1)) ok = false;
    }
    if (Array.isArray(schema.anyOf)) {
      const passes = schema.anyOf.some((child) => {
        const scratch: string[] = [];
        return createVisitor(root, scratch, 1)(child, value, at, depth + 1);
      });
      if (!passes) {
        push(at, "does not match any allowed schema");
        ok = false;
      }
    }
    if (Array.isArray(schema.oneOf)) {
      const matches = schema.oneOf.filter((child) => {
        const scratch: string[] = [];
        return createVisitor(root, scratch, 1)(child, value, at, depth + 1);
      });
      if (matches.length !== 1) {
        push(at, "must match exactly one allowed schema");
        ok = false;
      }
    }
    if (schema.not !== undefined) {
      const scratch: string[] = [];
      if (createVisitor(root, scratch, 1)(schema.not, value, at, depth + 1)) {
        push(at, "matches a forbidden schema");
        ok = false;
      }
    }
    return ok;
  };
  return visit;
}

/** Validate `value` against a JSON Schema document. Returns bounded messages. */
export function validateJsonSchema(schema: unknown, value: unknown, maxErrors = 8): SchemaValidation {
  const errors: string[] = [];
  const visit = createVisitor(schema, errors, maxErrors);
  const ok = visit(schema, value, "$", 0);
  return ok && errors.length === 0 ? { ok: true } : { ok: false, errors };
}
