import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { stableJson } from "./hash";

export const RELEASE_FORMAT = "ultra.release/1";
export const MAX_RELEASE_ARCHIVE_BYTES = 25 * 1024 * 1024;
export const MAX_RELEASE_BYTES = 40 * 1024 * 1024;
export const MAX_RELEASE_META_BYTES = 256 * 1024;
const MAX_META_DEPTH = 32;
const MAX_META_NODES = 5000;
const MAX_PUBLIC_KEY_PEM_BYTES = 4096;

export type ReleaseMeta = {
  id: string;
  version: string;
  name?: string;
  description?: string;
  publisher?: string;
  domain?: string;
  license?: string;
  irHash?: string;
  publishedAt?: number;
  tags?: string[];
  capabilities?: Record<string, unknown>;
  [key: string]: unknown;
};

export type PublisherKeyPair = {
  publicKeyPem: string;
  privateKeyPem: string;
  keyId: string;
};

export type ReleaseEnvelope = {
  format: typeof RELEASE_FORMAT;
  meta: ReleaseMeta;
  archiveSha256: string;
  archiveBase64: string;
  signature: string;
  keyId: string;
  publicKeyPem: string;
};

export type VerifyReleaseResult =
  | {
      ok: true;
      meta: ReleaseMeta;
      archive: Uint8Array;
      keyId: string;
      publicKeyPem: string;
    }
  | { ok: false; reason: string };

export type PublicKeyRing = {
  keys: Record<string, string>;
  revoked?: string[];
};

const ENVELOPE_KEYS = [
  "archiveBase64",
  "archiveSha256",
  "format",
  "keyId",
  "meta",
  "publicKeyPem",
  "signature",
] as const;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function archiveDigest(bytes: Uint8Array): string {
  return `sha256:${sha256Hex(bytes)}`;
}

function isUint8Array(value: unknown): value is Uint8Array {
  if (value instanceof Uint8Array) return true;
  return ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertEd25519Key(key: KeyObject, kind: string): void {
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error(`${kind} must be an Ed25519 key`);
  }
}

function keyIdForKey(publicKey: KeyObject): string {
  const der = publicKey.export({ type: "spki", format: "der" });
  const raw = der.subarray(der.byteLength - 32);
  return `ed25519:${sha256Hex(raw)}`;
}

/** `ed25519:<hex sha256 of the raw 32-byte public key>`. */
export function deriveKeyId(publicKeyPem: string): string {
  const publicKey = createPublicKey({ key: publicKeyPem, format: "pem" });
  assertEd25519Key(publicKey, "public key");
  return keyIdForKey(publicKey);
}

function validateJsonValue(value: unknown, depth: number, state: { nodes: number }, pathLabel: string): string | null {
  state.nodes += 1;
  if (state.nodes > MAX_META_NODES) return "metadata is too large";
  if (depth > MAX_META_DEPTH) return "metadata is nested too deeply";
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return null;
    case "number":
      return Number.isFinite(value) ? null : `${pathLabel} is not a finite number`;
    case "object": {
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) {
          const issue = validateJsonValue(value[index], depth + 1, state, `${pathLabel}[${index}]`);
          if (issue !== null) return issue;
        }
        return null;
      }
      if (!isPlainObject(value)) return `${pathLabel} is not a plain object`;
      const keys = Object.keys(value);
      if (keys.length > 256) return `${pathLabel} has too many keys`;
      for (const key of keys) {
        if (key.length === 0 || key.length > 128) return `${pathLabel} has an invalid key`;
        if (key === "__proto__" || key === "prototype" || key === "constructor") {
          return `${pathLabel} has a forbidden key ${key}`;
        }
        const issue = validateJsonValue(value[key], depth + 1, state, `${pathLabel}.${key}`);
        if (issue !== null) return issue;
      }
      return null;
    }
    default:
      return `${pathLabel} is not valid JSON`;
  }
}

function optionalString(meta: Record<string, unknown>, key: string, maxLength: number): string | null {
  if (meta[key] === undefined) return null;
  const value = meta[key];
  if (typeof value !== "string" || value.length > maxLength)
    return `meta.${key} must be a string of at most ${maxLength} characters`;
  return null;
}

function metaIssue(meta: unknown): string | null {
  if (!isPlainObject(meta)) return "meta must be a JSON object";
  const structural = validateJsonValue(meta, 0, { nodes: 0 }, "meta");
  if (structural !== null) return structural;
  if (typeof meta.id !== "string" || meta.id.length === 0 || meta.id.length > 128) {
    return "meta.id must be a non-empty string of at most 128 characters";
  }
  if (typeof meta.version !== "string" || meta.version.length === 0 || meta.version.length > 64) {
    return "meta.version must be a non-empty string of at most 64 characters";
  }
  for (const [key, maxLength] of [
    ["name", 120],
    ["description", 4000],
    ["publisher", 120],
    ["domain", 64],
    ["license", 64],
    ["irHash", 128],
  ] as const) {
    const issue = optionalString(meta, key, maxLength);
    if (issue !== null) return issue;
  }
  if (meta.publishedAt !== undefined) {
    if (typeof meta.publishedAt !== "number" || !Number.isFinite(meta.publishedAt) || meta.publishedAt < 0) {
      return "meta.publishedAt must be a non-negative finite number";
    }
  }
  if (meta.tags !== undefined) {
    if (!Array.isArray(meta.tags) || meta.tags.length > 20) return "meta.tags must be an array of at most 20 strings";
    for (const tag of meta.tags) {
      if (typeof tag !== "string" || tag.length === 0 || tag.length > 40)
        return "meta.tags entries must be short non-empty strings";
    }
  }
  const canonicalBytes = Buffer.byteLength(stableJson(meta), "utf8");
  if (canonicalBytes > MAX_RELEASE_META_BYTES) return `metadata exceeds the ${MAX_RELEASE_META_BYTES} byte cap`;
  return null;
}

/** Domain-separated payload: format + canonical meta digest + raw archive bytes. */
function signingPayload(meta: ReleaseMeta, archive: Uint8Array): Buffer {
  const metaDigest = sha256Hex(Buffer.from(stableJson(meta), "utf8"));
  return Buffer.concat([Buffer.from(`${RELEASE_FORMAT}\n${metaDigest}\n`, "utf8"), asBuffer(archive)]);
}

export function generatePublisherKeyPair(): PublisherKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  if (typeof publicKeyPem !== "string" || typeof privateKeyPem !== "string") {
    throw new Error("failed to export Ed25519 key pair as PEM");
  }
  return {
    publicKeyPem,
    privateKeyPem,
    keyId: keyIdForKey(publicKey),
  };
}

/**
 * Sign an archive and metadata into an `ultra.release/1` envelope.
 * The Ed25519 signature covers:
 *   `ultra.release/1\n<sha256(canonical metadata)>\n<archive bytes>`
 */
export function signRelease(archive: Uint8Array, privateKeyPem: string, meta: ReleaseMeta): Uint8Array {
  if (!isUint8Array(archive)) throw new TypeError("archive must be a Uint8Array");
  if (archive.byteLength > MAX_RELEASE_ARCHIVE_BYTES) {
    throw new Error(`archive exceeds the ${MAX_RELEASE_ARCHIVE_BYTES} byte cap`);
  }
  const issue = metaIssue(meta);
  if (issue !== null) throw new Error(`invalid release metadata: ${issue}`);

  const privateKey = createPrivateKey({ key: privateKeyPem, format: "pem" });
  assertEd25519Key(privateKey, "private key");
  const publicKey = createPublicKey(privateKey);
  assertEd25519Key(publicKey, "public key");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  if (typeof publicKeyPem !== "string") throw new Error("failed to export public key");
  const keyId = keyIdForKey(publicKey);
  const signature = sign(null, signingPayload(meta, archive), privateKey);
  const envelope: ReleaseEnvelope = {
    format: RELEASE_FORMAT,
    meta,
    archiveSha256: archiveDigest(archive),
    archiveBase64: asBuffer(archive).toString("base64"),
    signature: signature.toString("base64"),
    keyId,
    publicKeyPem,
  };
  return new Uint8Array(Buffer.from(`${stableJson(envelope, 2)}\n`, "utf8"));
}

function decodeBase64Strict(text: string): Buffer | null {
  if (!BASE64_RE.test(text)) return null;
  const decoded = Buffer.from(text, "base64");
  return decoded.toString("base64") === text ? decoded : null;
}

function fail(reason: string): VerifyReleaseResult {
  return { ok: false, reason };
}

/** Parse a static key ring: `{ keys: { [keyId]: publicKeyPem }, revoked?: keyId[] }`. */
export function loadPublicKeyRing(jsonText: string): PublicKeyRing {
  if (typeof jsonText !== "string" || Buffer.byteLength(jsonText, "utf8") > MAX_RELEASE_BYTES) {
    throw new Error("public key ring is too large");
  }
  let value: unknown;
  try {
    value = JSON.parse(jsonText);
  } catch {
    throw new Error("public key ring is not valid JSON");
  }
  if (!isPlainObject(value)) throw new Error("public key ring must be an object");
  for (const key of Object.keys(value)) {
    if (key !== "keys" && key !== "revoked") throw new Error(`public key ring has an unexpected field ${key}`);
  }
  if (!isPlainObject(value.keys)) throw new Error("public key ring keys must be an object");
  const keys: Record<string, string> = {};
  for (const [keyId, pem] of Object.entries(value.keys)) {
    if (keyId.length === 0 || keyId.length > 128) throw new Error("public key ring has an invalid key id");
    if (typeof pem !== "string" || pem.length === 0 || pem.length > MAX_PUBLIC_KEY_PEM_BYTES) {
      throw new Error(`public key ring entry ${keyId} is not a valid PEM string`);
    }
    keys[keyId] = pem;
  }
  if (value.revoked === undefined) return { keys };
  if (!Array.isArray(value.revoked)) throw new Error("public key ring revoked must be an array");
  const revoked: string[] = [];
  const seen = new Set<string>();
  for (const item of value.revoked) {
    if (typeof item !== "string" || item.length === 0 || item.length > 128) {
      throw new Error("public key ring revoked entries must be key ids");
    }
    if (seen.has(item)) throw new Error(`public key ring revokes ${item} more than once`);
    seen.add(item);
    revoked.push(item);
  }
  return { keys, revoked };
}

export function verifyRelease(releaseBytes: Uint8Array | string): VerifyReleaseResult {
  let text: string;
  if (typeof releaseBytes === "string") {
    if (Buffer.byteLength(releaseBytes, "utf8") > MAX_RELEASE_BYTES) return fail("release envelope is too large");
    text = releaseBytes;
  } else if (isUint8Array(releaseBytes)) {
    if (releaseBytes.byteLength > MAX_RELEASE_BYTES) return fail("release envelope is too large");
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(releaseBytes);
    } catch {
      return fail("release envelope is not valid UTF-8");
    }
  } else {
    return fail("release must be release bytes or JSON text");
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail("release envelope is not valid JSON");
  }
  if (!isPlainObject(value)) return fail("release envelope must be a JSON object");
  const keys = Object.keys(value).sort();
  if (keys.length !== ENVELOPE_KEYS.length || keys.some((key, index) => key !== ENVELOPE_KEYS[index])) {
    return fail("release envelope has missing or unexpected fields");
  }

  const format = value.format;
  const meta = value.meta;
  const archiveSha256 = value.archiveSha256;
  const archiveBase64 = value.archiveBase64;
  const signatureText = value.signature;
  const keyId = value.keyId;
  const publicKeyPem = value.publicKeyPem;
  if (
    typeof format !== "string" ||
    typeof archiveSha256 !== "string" ||
    typeof archiveBase64 !== "string" ||
    typeof signatureText !== "string" ||
    typeof keyId !== "string" ||
    typeof publicKeyPem !== "string"
  ) {
    return fail("release envelope fields have the wrong types");
  }
  if (format !== RELEASE_FORMAT) return fail(`unsupported release format: ${format}`);
  if (!DIGEST_RE.test(archiveSha256)) return fail("archiveSha256 is not a valid sha256 digest");
  if (publicKeyPem.length === 0 || publicKeyPem.length > MAX_PUBLIC_KEY_PEM_BYTES) {
    return fail("publicKeyPem is missing or too large");
  }
  if (keyId.length > 128) return fail("keyId is malformed");

  const metaProblem = metaIssue(meta);
  if (metaProblem !== null) return fail(`invalid release metadata: ${metaProblem}`);

  const archiveLimitBase64 = Math.ceil(MAX_RELEASE_ARCHIVE_BYTES / 3) * 4 + 4;
  if (archiveBase64.length > archiveLimitBase64) return fail("archive exceeds the release size cap");
  const archive = decodeBase64Strict(archiveBase64);
  if (archive === null) return fail("archiveBase64 is not valid base64");
  if (archive.byteLength > MAX_RELEASE_ARCHIVE_BYTES) return fail("archive exceeds the release size cap");

  const computedDigest = archiveDigest(archive);
  if (computedDigest !== archiveSha256) return fail("archive digest does not match archive bytes");

  const signature = decodeBase64Strict(signatureText);
  if (signature === null) return fail("signature is not valid base64");
  if (signature.byteLength !== 64) return fail("signature must be 64 bytes");

  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey({ key: publicKeyPem, format: "pem" });
    assertEd25519Key(publicKey, "public key");
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid public key";
    return fail(`publicKeyPem is not a valid Ed25519 key: ${detail}`);
  }
  let computedKeyId: string;
  try {
    computedKeyId = keyIdForKey(publicKey);
  } catch {
    return fail("failed to derive key id from public key");
  }
  if (keyId !== computedKeyId) return fail("keyId does not match the public key");

  try {
    const ok = verify(null, signingPayload(meta as ReleaseMeta, archive), publicKey, signature);
    if (!ok) return fail("signature verification failed");
  } catch {
    return fail("signature verification failed");
  }
  return {
    ok: true,
    meta: meta as ReleaseMeta,
    archive: new Uint8Array(archive),
    keyId,
    publicKeyPem,
  };
}
