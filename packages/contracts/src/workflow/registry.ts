import { stableJson } from "./hash";

export const REGISTRY_SCHEMA = "ultra.registry/1";
export const MAX_REGISTRY_BYTES = 8 * 1024 * 1024;
const MAX_REGISTRY_PACKAGES = 10_000;

const ID_RE = /^[a-z0-9][a-z0-9-]*\/[a-z][a-z0-9-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HASH_RE = /^sha256:[a-f0-9]{64}$/;

export const REGISTRY_DOMAINS = ["code", "web", "media", "motion", "writing", "custom"] as const;
export type RegistryDomain = (typeof REGISTRY_DOMAINS)[number];

export type RegistryCapabilities = {
  fs?: { read?: string[]; write?: string[] };
  net?: string[];
  exec?: string[];
  secrets?: string[];
  ui?: { windows?: number };
};

export type RegistryPackage = {
  id: string;
  version: string;
  name: string;
  description: string;
  publisher: string;
  domain: RegistryDomain;
  license: string;
  verified: boolean;
  irHash: string;
  archiveUrl?: string;
  archiveSha256?: string;
  releaseUrl?: string;
  publishedAt: number;
  revoked?: boolean;
  revokedReason?: string;
  capabilities?: RegistryCapabilities;
  permissions?: string[];
  tags?: string[];
};

export type RegistryReleaseInput = {
  id: string;
  version: string;
  name: string;
  description: string;
  publisher: string;
  domain: RegistryDomain;
  license: string;
  verified?: boolean;
  irHash: string;
  archiveUrl?: string;
  archiveSha256?: string;
  releaseUrl?: string;
  publishedAt: number;
  capabilities?: RegistryCapabilities;
  permissions?: string[];
  tags?: string[];
};

export type RegistryIndex = {
  schema: typeof REGISTRY_SCHEMA;
  generatedAt: number;
  packages: RegistryPackage[];
};

export type RegistrySearchQuery = {
  text?: string;
  query?: string;
  domain?: RegistryDomain;
  publisher?: string;
  tag?: string;
  includeRevoked?: boolean;
};

export type BuildRegistryOptions = {
  generatedAt?: number;
};

export type ParseRegistryResult = { ok: true; index: RegistryIndex } | { ok: false; reason: string; issues: string[] };

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseSemver(version: string): { core: [number, number, number]; pre: string[] } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (match === null) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split("."),
  };
}

function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const a = Number(left);
    const b = Number(right);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return compare(left, right);
}

/** Semver ordering: negative when left is older than right. */
function compareSemver(left: string, right: string): number {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === null || b === null) return compare(left, right);
  for (let index = 0; index < 3; index += 1) {
    const x = a.core[index] as number;
    const y = b.core[index] as number;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const length = Math.min(a.pre.length, b.pre.length);
  for (let index = 0; index < length; index += 1) {
    const result = compareIdentifiers(a.pre[index] as string, b.pre[index] as string);
    if (result !== 0) return result;
  }
  return a.pre.length < b.pre.length ? -1 : a.pre.length > b.pre.length ? 1 : 0;
}

/** Deterministic order: package id ascending, then semver descending (newest first). */
function sortPackages(packages: ReadonlyArray<RegistryPackage>): RegistryPackage[] {
  return [...packages].sort((left, right) => {
    const byId = compare(left.id, right.id);
    if (byId !== 0) return byId;
    const byVersion = compareSemver(right.version, left.version);
    if (byVersion !== 0) return byVersion;
    if (left.publishedAt !== right.publishedAt) return right.publishedAt - left.publishedAt;
    return compare(left.name, right.name);
  });
}

function requireString(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  issues: string[],
  prefix: string,
): string | null {
  const value = record[key];
  if (typeof value !== "string" || value.length < min || value.length > max) {
    issues.push(`${prefix}.${key} must be a string of ${min}-${max} characters`);
    return null;
  }
  return value;
}

function optionalStringField(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  issues: string[],
  prefix: string,
): string | undefined {
  if (record[key] === undefined) return undefined;
  const value = record[key];
  if (typeof value !== "string" || value.length < min || value.length > max) {
    issues.push(`${prefix}.${key} must be a string of ${min}-${max} characters`);
    return undefined;
  }
  return value;
}

function stringArrayField(
  value: unknown,
  field: string,
  maxItems: number,
  maxLength: number,
  issues: string[],
  unique = false,
): string[] | undefined {
  if (!Array.isArray(value)) {
    issues.push(`${field} must be an array of strings`);
    return undefined;
  }
  if (value.length > maxItems) {
    issues.push(`${field} has more than ${maxItems} entries`);
    return undefined;
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== "string" || item.length === 0 || item.length > maxLength) {
      issues.push(`${field}[${index}] must be a non-empty string of at most ${maxLength} characters`);
      continue;
    }
    if (unique && seen.has(item)) {
      issues.push(`${field} contains duplicate entry ${item}`);
      continue;
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

function parseCapabilities(value: unknown, field: string, issues: string[]): RegistryCapabilities | undefined {
  if (!isPlainObject(value)) {
    issues.push(`${field} must be an object`);
    return undefined;
  }
  const allowed = new Set(["fs", "net", "exec", "secrets", "ui"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(`${field}.${key} is not a known capability field`);
  }
  const out: RegistryCapabilities = {};
  if (value.fs !== undefined) {
    if (!isPlainObject(value.fs)) {
      issues.push(`${field}.fs must be an object`);
    } else {
      const fsOut: { read?: string[]; write?: string[] } = {};
      for (const key of Object.keys(value.fs)) {
        if (key !== "read" && key !== "write") issues.push(`${field}.fs.${key} is not a known field`);
      }
      if (value.fs.read !== undefined) {
        const read = stringArrayField(value.fs.read, `${field}.fs.read`, 200, 240, issues);
        if (read !== undefined) fsOut.read = read;
      }
      if (value.fs.write !== undefined) {
        const write = stringArrayField(value.fs.write, `${field}.fs.write`, 200, 240, issues);
        if (write !== undefined) fsOut.write = write;
      }
      out.fs = fsOut;
    }
  }
  for (const key of ["net", "exec", "secrets"] as const) {
    if (value[key] !== undefined) {
      const list = stringArrayField(value[key], `${field}.${key}`, 200, 240, issues);
      if (list !== undefined) out[key] = list;
    }
  }
  if (value.ui !== undefined) {
    if (!isPlainObject(value.ui)) {
      issues.push(`${field}.ui must be an object`);
    } else {
      for (const key of Object.keys(value.ui)) {
        if (key !== "windows") issues.push(`${field}.ui.${key} is not a known field`);
      }
      const windows = value.ui.windows;
      if (windows !== undefined) {
        if (
          typeof windows !== "number" ||
          !Number.isFinite(windows) ||
          !Number.isInteger(windows) ||
          windows < 0 ||
          windows > 100
        ) {
          issues.push(`${field}.ui.windows must be an integer from 0 to 100`);
        } else {
          out.ui = { windows };
        }
      } else {
        out.ui = {};
      }
    }
  }
  return out;
}

type PackageMode = "release" | "package";

function parsePackageFields(
  value: unknown,
  prefix: string,
  mode: PackageMode,
): { ok: true; pkg: RegistryPackage } | { ok: false; issues: string[] } {
  if (!isPlainObject(value)) return { ok: false, issues: [`${prefix} must be an object`] };
  const issues: string[] = [];
  const common = [
    "id",
    "version",
    "name",
    "description",
    "publisher",
    "domain",
    "license",
    "verified",
    "irHash",
    "archiveUrl",
    "archiveSha256",
    "releaseUrl",
    "publishedAt",
    "capabilities",
    "permissions",
    "tags",
  ];
  const allowed = new Set(mode === "package" ? [...common, "revoked", "revokedReason"] : common);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(`${prefix}.${key} is not a known field`);
  }

  const id = requireString(value, "id", 3, 128, issues, prefix);
  if (id !== null && !ID_RE.test(id)) issues.push(`${prefix}.id is not a valid workflow id`);
  const version = requireString(value, "version", 5, 64, issues, prefix);
  if (version !== null && !SEMVER_RE.test(version)) issues.push(`${prefix}.version is not valid semver`);
  const name = requireString(value, "name", 1, 120, issues, prefix);
  const description = requireString(value, "description", 1, 4000, issues, prefix);
  const publisher = requireString(value, "publisher", 1, 120, issues, prefix);
  const domain = requireString(value, "domain", 1, 32, issues, prefix);
  if (domain !== null && !(REGISTRY_DOMAINS as readonly string[]).includes(domain)) {
    issues.push(`${prefix}.domain must be one of ${REGISTRY_DOMAINS.join(", ")}`);
  }
  const license = requireString(value, "license", 1, 64, issues, prefix);
  const irHash = requireString(value, "irHash", 71, 71, issues, prefix);
  if (irHash !== null && !HASH_RE.test(irHash)) issues.push(`${prefix}.irHash must be a sha256 digest`);

  let verified = false;
  if (mode === "package" || value.verified !== undefined) {
    if (typeof value.verified !== "boolean") issues.push(`${prefix}.verified must be a boolean`);
    else verified = value.verified;
  }

  const publishedAt = value.publishedAt;
  if (typeof publishedAt !== "number" || !Number.isFinite(publishedAt) || publishedAt < 0) {
    issues.push(`${prefix}.publishedAt must be a non-negative finite number`);
  }

  const archiveUrl = optionalStringField(value, "archiveUrl", 1, 2048, issues, prefix);
  const releaseUrl = optionalStringField(value, "releaseUrl", 1, 2048, issues, prefix);
  const archiveSha256 = optionalStringField(value, "archiveSha256", 71, 71, issues, prefix);
  if (archiveSha256 !== undefined && !HASH_RE.test(archiveSha256)) {
    issues.push(`${prefix}.archiveSha256 must be a sha256 digest`);
  }

  let capabilities: RegistryCapabilities | undefined;
  if (value.capabilities !== undefined) {
    capabilities = parseCapabilities(value.capabilities, `${prefix}.capabilities`, issues);
  }
  let permissions: string[] | undefined;
  if (value.permissions !== undefined) {
    permissions = stringArrayField(value.permissions, `${prefix}.permissions`, 200, 200, issues, true);
  }
  let tags: string[] | undefined;
  if (value.tags !== undefined) {
    tags = stringArrayField(value.tags, `${prefix}.tags`, 20, 40, issues, true);
  }

  let revoked: boolean | undefined;
  let revokedReason: string | undefined;
  if (mode === "package") {
    if (value.revoked !== undefined) {
      if (typeof value.revoked !== "boolean") issues.push(`${prefix}.revoked must be a boolean`);
      else revoked = value.revoked;
    }
    revokedReason = optionalStringField(value, "revokedReason", 1, 500, issues, prefix);
  }

  if (issues.length > 0) return { ok: false, issues };

  const pkg: RegistryPackage = {
    id: id as string,
    version: version as string,
    name: name as string,
    description: description as string,
    publisher: publisher as string,
    domain: domain as RegistryDomain,
    license: license as string,
    verified,
    irHash: irHash as string,
    publishedAt: publishedAt as number,
  };
  if (archiveUrl !== undefined) pkg.archiveUrl = archiveUrl;
  if (archiveSha256 !== undefined) pkg.archiveSha256 = archiveSha256;
  if (releaseUrl !== undefined) pkg.releaseUrl = releaseUrl;
  if (revoked !== undefined) pkg.revoked = revoked;
  if (revokedReason !== undefined) pkg.revokedReason = revokedReason;
  if (capabilities !== undefined) pkg.capabilities = capabilities;
  if (permissions !== undefined) pkg.permissions = permissions;
  if (tags !== undefined) pkg.tags = tags;
  return { ok: true, pkg };
}

function releaseToPackage(release: RegistryReleaseInput): RegistryPackage {
  const parsed = parsePackageFields(release, "release", "release");
  if (!parsed.ok) throw new Error(`invalid release: ${parsed.issues[0]}`);
  return parsed.pkg;
}

function packageKey(pkg: { id: string; version: string }): string {
  return `${pkg.id}@${pkg.version}`;
}

export function validateRegistryIndex(value: unknown): string[] {
  if (!isPlainObject(value)) return ["registry index must be a JSON object"];
  const issues: string[] = [];
  const allowed = new Set(["schema", "generatedAt", "packages"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push(`registry.${key} is not a known field`);
  }
  if (value.schema !== REGISTRY_SCHEMA) issues.push(`registry.schema must be ${REGISTRY_SCHEMA}`);
  if (typeof value.generatedAt !== "number" || !Number.isFinite(value.generatedAt) || value.generatedAt < 0) {
    issues.push("registry.generatedAt must be a non-negative finite number");
  }
  if (!Array.isArray(value.packages)) {
    issues.push("registry.packages must be an array");
  } else if (value.packages.length > MAX_REGISTRY_PACKAGES) {
    issues.push(`registry.packages has more than ${MAX_REGISTRY_PACKAGES} entries`);
  } else {
    const seen = new Set<string>();
    for (let index = 0; index < value.packages.length; index += 1) {
      const parsed = parsePackageFields(value.packages[index], `packages[${index}]`, "package");
      if (!parsed.ok) {
        issues.push(...parsed.issues);
        continue;
      }
      const key = packageKey(parsed.pkg);
      if (seen.has(key)) issues.push(`duplicate package version ${key}`);
      seen.add(key);
    }
  }
  return issues;
}

export function parseRegistryIndex(text: string): ParseRegistryResult {
  if (typeof text !== "string")
    return {
      ok: false,
      reason: "registry index must be text",
      issues: ["registry index must be text"],
    };
  if (Buffer.byteLength(text, "utf8") > MAX_REGISTRY_BYTES) {
    const reason = `registry index exceeds the ${MAX_REGISTRY_BYTES} byte cap`;
    return { ok: false, reason, issues: [reason] };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    const reason = `registry index is not valid JSON: ${detail}`;
    return { ok: false, reason, issues: [reason] };
  }
  const issues = validateRegistryIndex(value);
  if (issues.length > 0) return { ok: false, reason: issues[0] as string, issues };
  const record = value as Record<string, unknown>;
  const packages: RegistryPackage[] = [];
  for (const item of record.packages as unknown[]) {
    const parsed = parsePackageFields(item, "packages", "package");
    if (parsed.ok) packages.push(parsed.pkg);
  }
  return {
    ok: true,
    index: {
      schema: REGISTRY_SCHEMA,
      generatedAt: record.generatedAt as number,
      packages: sortPackages(packages),
    },
  };
}

export function serializeRegistryIndex(index: RegistryIndex): string {
  return `${stableJson(index, 2)}\n`;
}

export function buildRegistry(changes: RegistryReleaseInput[], options: BuildRegistryOptions = {}): RegistryIndex {
  const byKey = new Map<string, RegistryPackage>();
  for (const change of changes) {
    const pkg = releaseToPackage(change);
    const key = packageKey(pkg);
    if (byKey.has(key)) throw new Error(`duplicate release ${key}`);
    byKey.set(key, pkg);
  }
  const packages = sortPackages([...byKey.values()]);
  let generatedAt: number;
  if (options.generatedAt !== undefined) {
    if (typeof options.generatedAt !== "number" || !Number.isFinite(options.generatedAt) || options.generatedAt < 0) {
      throw new Error("generatedAt must be a non-negative finite number");
    }
    generatedAt = options.generatedAt;
  } else {
    generatedAt = packages.reduce((max, pkg) => Math.max(max, pkg.publishedAt), 0);
  }
  return { schema: REGISTRY_SCHEMA, generatedAt, packages };
}

export function mergeRelease(index: RegistryIndex | null, release: RegistryReleaseInput): RegistryIndex {
  if (index !== null) {
    const issues = validateRegistryIndex(index);
    if (issues.length > 0) throw new Error(`invalid registry index: ${issues[0]}`);
  }
  const pkg = releaseToPackage(release);
  const packages = index === null ? [] : index.packages;
  if (packages.some((existing) => existing.id === pkg.id && existing.version === pkg.version)) {
    throw new Error(`duplicate release ${packageKey(pkg)}`);
  }
  return {
    schema: REGISTRY_SCHEMA,
    generatedAt: index === null ? pkg.publishedAt : Math.max(index.generatedAt, pkg.publishedAt),
    packages: sortPackages([...packages, pkg]),
  };
}

export function yankRelease(index: RegistryIndex, id: string, version: string, reason?: string): RegistryIndex {
  const issues = validateRegistryIndex(index);
  if (issues.length > 0) throw new Error(`invalid registry index: ${issues[0]}`);
  if (reason !== undefined && (typeof reason !== "string" || reason.length === 0 || reason.length > 500)) {
    throw new Error("yank reason must be a non-empty string of at most 500 characters");
  }
  const targetIndex = index.packages.findIndex((pkg) => pkg.id === id && pkg.version === version);
  if (targetIndex === -1) throw new Error(`release ${id}@${version} not found`);
  const packages = index.packages.map((pkg, current) => {
    if (current !== targetIndex) return pkg;
    const next: RegistryPackage = { ...pkg, revoked: true };
    if (reason !== undefined) next.revokedReason = reason;
    return next;
  });
  return { schema: REGISTRY_SCHEMA, generatedAt: index.generatedAt, packages };
}

export function searchRegistry(index: RegistryIndex, query: RegistrySearchQuery | string = {}): RegistryPackage[] {
  const q: RegistrySearchQuery = typeof query === "string" ? { text: query } : query;
  const rawText = q.text ?? q.query ?? "";
  const tokens = rawText
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  return index.packages.filter((pkg) => {
    if (!q.includeRevoked && pkg.revoked === true) return false;
    if (q.domain !== undefined && pkg.domain !== q.domain) return false;
    if (q.publisher !== undefined && pkg.publisher !== q.publisher) return false;
    if (q.tag !== undefined && !(pkg.tags ?? []).includes(q.tag)) return false;
    if (tokens.length === 0) return true;
    const haystack = [pkg.id, pkg.version, pkg.name, pkg.description, pkg.publisher, ...(pkg.tags ?? [])]
      .join("\n")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}
