import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  RELEASE_FORMAT,
  deriveKeyId,
  generatePublisherKeyPair,
  loadPublicKeyRing,
  signRelease,
  verifyRelease,
  type ReleaseEnvelope,
  type ReleaseMeta,
} from "./signing";

const ARCHIVE = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4, 5, 6, 7]);
const META: ReleaseMeta = {
  id: "acme/hello",
  version: "1.2.3",
  name: "Hello",
  description: "A signed workflow package.",
  publisher: "acme",
  tags: ["greeting"],
};

function archiveHash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function envelopeOf(release: Uint8Array | string): ReleaseEnvelope {
  return JSON.parse(typeof release === "string" ? release : Buffer.from(release).toString("utf8")) as ReleaseEnvelope;
}

function releaseText(envelope: ReleaseEnvelope): string {
  return `${JSON.stringify(envelope)}\n`;
}

describe("release signing and verification", () => {
  it("generates Ed25519 key pairs with stable key ids", () => {
    const first = generatePublisherKeyPair();
    const second = generatePublisherKeyPair();
    expect(first.publicKeyPem).toContain("BEGIN PUBLIC KEY");
    expect(first.privateKeyPem).toContain("BEGIN PRIVATE KEY");
    expect(first.keyId).toMatch(/^ed25519:[a-f0-9]{64}$/);
    expect(deriveKeyId(first.publicKeyPem)).toBe(first.keyId);
    expect(second.keyId).not.toBe(first.keyId);
  });

  it("round-trips signRelease and verifyRelease", () => {
    const keys = generatePublisherKeyPair();
    const release = signRelease(ARCHIVE, keys.privateKeyPem, META);
    const text = Buffer.from(release).toString("utf8");
    expect(text.endsWith("\n")).toBe(true);
    const envelope = envelopeOf(release);
    expect(envelope.format).toBe(RELEASE_FORMAT);
    expect(envelope.keyId).toBe(keys.keyId);
    expect(envelope.publicKeyPem).toBe(keys.publicKeyPem);
    expect(envelope.archiveSha256).toBe(archiveHash(ARCHIVE));
    expect(Buffer.from(envelope.archiveBase64, "base64")).toEqual(Buffer.from(ARCHIVE));

    const verified = verifyRelease(release);
    if (!verified.ok) throw new Error(verified.reason);
    expect(verified.meta).toEqual(META);
    expect(verified.archive).toEqual(ARCHIVE);
    expect(verified.keyId).toBe(keys.keyId);
    expect(verified.publicKeyPem).toBe(keys.publicKeyPem);

    const fromText = verifyRelease(text);
    expect(fromText.ok).toBe(true);
  });

  it("fails when an archive byte is tampered with", () => {
    const keys = generatePublisherKeyPair();
    const envelope = envelopeOf(signRelease(ARCHIVE, keys.privateKeyPem, META));
    const tampered = Buffer.from(ARCHIVE);
    tampered[0] = (tampered[0] as number) ^ 0xff;
    envelope.archiveBase64 = tampered.toString("base64");
    const digestResult = verifyRelease(releaseText(envelope));
    expect(digestResult.ok).toBe(false);
    if (!digestResult.ok) expect(digestResult.reason).toContain("digest");

    // Even with a matching digest, the signature covers the archive bytes.
    envelope.archiveSha256 = archiveHash(tampered);
    const signatureResult = verifyRelease(releaseText(envelope));
    expect(signatureResult.ok).toBe(false);
    if (!signatureResult.ok) expect(signatureResult.reason).toContain("signature");
  });

  it("fails when metadata is tampered with", () => {
    const keys = generatePublisherKeyPair();
    const envelope = envelopeOf(signRelease(ARCHIVE, keys.privateKeyPem, META));
    envelope.meta = { ...envelope.meta, name: "Evil" };
    const result = verifyRelease(releaseText(envelope));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("signature");
  });

  it("fails with a different public key", () => {
    const signer = generatePublisherKeyPair();
    const other = generatePublisherKeyPair();
    const envelope = envelopeOf(signRelease(ARCHIVE, signer.privateKeyPem, META));
    envelope.publicKeyPem = other.publicKeyPem;
    envelope.keyId = other.keyId;
    const result = verifyRelease(releaseText(envelope));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("signature");

    const tamperedId = envelopeOf(signRelease(ARCHIVE, signer.privateKeyPem, META));
    tamperedId.keyId = other.keyId;
    const idResult = verifyRelease(releaseText(tamperedId));
    expect(idResult.ok).toBe(false);
    if (!idResult.ok) expect(idResult.reason).toContain("keyId");
  });

  it("rejects malformed base64, malformed envelopes and oversized metadata", () => {
    const keys = generatePublisherKeyPair();
    const base = envelopeOf(signRelease(ARCHIVE, keys.privateKeyPem, META));

    const badBase64 = { ...base, archiveBase64: "!!!not-base64!!!" };
    const badBase64Result = verifyRelease(releaseText(badBase64));
    expect(badBase64Result.ok).toBe(false);
    if (!badBase64Result.ok) expect(badBase64Result.reason).toContain("base64");

    const badPadding = { ...base, archiveBase64: `${base.archiveBase64}=` };
    const badPaddingResult = verifyRelease(releaseText(badPadding));
    expect(badPaddingResult.ok).toBe(false);
    if (!badPaddingResult.ok) expect(badPaddingResult.reason).toContain("base64");

    const badSignature = { ...base, signature: "AAAA" };
    const badSignatureResult = verifyRelease(releaseText(badSignature));
    expect(badSignatureResult.ok).toBe(false);
    if (!badSignatureResult.ok) expect(badSignatureResult.reason).toContain("64 bytes");

    const badFormat = {
      ...base,
      format: "ultra.release/2",
    } as unknown as ReleaseEnvelope;
    expect(verifyRelease(releaseText(badFormat)).ok).toBe(false);

    const extraField = { ...base, extra: true };
    expect(verifyRelease(JSON.stringify(extraField)).ok).toBe(false);
    expect(verifyRelease("not json").ok).toBe(false);

    const oversizedMeta = {
      ...base,
      meta: { ...base.meta, padding: "a".repeat(300_000) },
    };
    const oversizedResult = verifyRelease(releaseText(oversizedMeta));
    expect(oversizedResult.ok).toBe(false);
    if (!oversizedResult.ok) expect(oversizedResult.reason).toContain("metadata");
  });

  it("refuses oversized input when signing or verifying", () => {
    const keys = generatePublisherKeyPair();
    const oversizedMeta: ReleaseMeta = {
      ...META,
      padding: "a".repeat(300_000),
    };
    expect(() => signRelease(ARCHIVE, keys.privateKeyPem, oversizedMeta)).toThrow(/metadata/i);
    expect(verifyRelease("x".repeat(40 * 1024 * 1024 + 1)).ok).toBe(false);
  });

  it("rejects non-Ed25519 keys", () => {
    const keys = generatePublisherKeyPair();
    expect(() => signRelease(ARCHIVE, "not a pem", META)).toThrow();
    expect(() => deriveKeyId("not a pem")).toThrow();
    expect(keys.privateKeyPem).toContain("PRIVATE KEY");
  });

  it("loads and validates a static public key ring", () => {
    const keys = generatePublisherKeyPair();
    const ring = loadPublicKeyRing(
      JSON.stringify({
        keys: { [keys.keyId]: keys.publicKeyPem },
        revoked: ["ed25519:old"],
      }),
    );
    expect(ring.keys[keys.keyId]).toBe(keys.publicKeyPem);
    expect(ring.revoked).toEqual(["ed25519:old"]);
    expect(() => loadPublicKeyRing("not json")).toThrow(/JSON/);
    expect(() => loadPublicKeyRing(JSON.stringify({ keys: [] }))).toThrow(/object/);
    expect(() => loadPublicKeyRing(JSON.stringify({ keys: {}, revoked: ["x", "x"] }))).toThrow(/more than once/);
  });
});
