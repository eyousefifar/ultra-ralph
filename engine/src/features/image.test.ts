import { describe, expect, it } from "bun:test";
import { compareImages, getImageMetadata, probeImageSupport, resizeImage, transformImage } from "./image";

// 1x1 transparent PNG.
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lYVwWQAAAABJRU5ErkJggg==";

function tinyPng(): Uint8Array {
  const binary = atob(PNG_1X1_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

describe("image utilities", () => {
  it("probes Bun.Image availability", () => {
    const support = probeImageSupport();
    expect(support.available).toBe(true);
    expect(support.backend === "bun" || support.backend === "system").toBe(true);
  });

  it("reads metadata from tiny PNG bytes", async () => {
    const input = tinyPng();
    const result = await getImageMetadata(input);
    expect(result).toEqual({
      ok: true,
      value: { width: 1, height: 1, format: "png" },
    });
  });

  it("resizes and encodes PNG/WebP bytes in memory", async () => {
    const input = tinyPng();
    const resized = await resizeImage(input, {
      width: 2,
      height: 2,
      format: "png",
    });
    expect(resized.ok).toBe(true);
    if (!resized.ok) throw new Error(resized.message);
    expect(resized.value.width).toBe(2);
    expect(resized.value.height).toBe(2);
    expect(resized.value.format).toBe("png");
    expect(Array.from(resized.value.bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const metadata = await getImageMetadata(resized.value.bytes);
    expect(metadata).toEqual({
      ok: true,
      value: { width: 2, height: 2, format: "png" },
    });

    const webp = await transformImage(input, {
      resize: { width: 3, height: 2 },
      format: "webp",
      quality: 80,
    });
    expect(webp.ok).toBe(true);
    if (!webp.ok) throw new Error(webp.message);
    expect(webp.value.width).toBe(3);
    expect(webp.value.height).toBe(2);
    expect(webp.value.format).toBe("webp");
    const webpMeta = await getImageMetadata(webp.value.bytes);
    expect(webpMeta).toEqual({
      ok: true,
      value: { width: 3, height: 2, format: "webp" },
    });
  });

  it("keeps aspect ratio when height is omitted", async () => {
    const resized = await resizeImage(tinyPng(), {
      width: 4,
      format: "png",
      fit: "inside",
    });
    expect(resized.ok).toBe(true);
    if (!resized.ok) throw new Error(resized.message);
    expect(resized.value.width).toBe(4);
    expect(resized.value.height).toBe(4);
  });

  it("returns typed errors for invalid input, caps and options", async () => {
    const invalid = await getImageMetadata(new Uint8Array([1, 2, 3, 4]));
    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error("expected failure");
    expect(invalid.code).toBe("invalid_image");

    const empty = await getImageMetadata(new Uint8Array());
    expect(empty).toMatchObject({ ok: false, code: "invalid_input" });

    const notBytes = await getImageMetadata("not bytes" as never);
    expect(notBytes).toMatchObject({ ok: false, code: "invalid_input" });

    const tooLarge = await getImageMetadata(tinyPng(), { maxInputBytes: 5 });
    expect(tooLarge).toMatchObject({ ok: false, code: "input_too_large" });

    const badOption = await getImageMetadata(tinyPng(), { maxInputBytes: 0 });
    expect(badOption).toMatchObject({ ok: false, code: "invalid_options" });

    const badResize = await resizeImage(tinyPng(), { width: 0 });
    expect(badResize).toMatchObject({ ok: false, code: "invalid_options" });

    const badQuality = await transformImage(tinyPng(), {
      format: "jpeg",
      quality: 101,
    });
    expect(badQuality).toMatchObject({ ok: false, code: "invalid_options" });

    const badFormat = await transformImage(tinyPng(), {
      format: "gif" as never,
    });
    expect(badFormat).toMatchObject({ ok: false, code: "invalid_options" });

    const capped = await transformImage(tinyPng(), {
      format: "png",
      maxOutputBytes: 10,
    });
    expect(capped).toMatchObject({ ok: false, code: "output_too_large" });

    const pixelCap = await getImageMetadata(tinyPng(), { maxPixels: 1 });
    expect(pixelCap.ok).toBe(true);
  });

  it("compares images by dimensions and normalized pixels", async () => {
    const input = tinyPng();
    const same = await compareImages(input, input);
    expect(same.equal).toBe(true);
    if (same.equal) expect(same.left).toEqual({ width: 1, height: 1, format: "png" });
    const wider = await new Bun.Image(input).resize(2, 1).png().bytes();
    const different = await compareImages(input, wider);
    expect(different.equal).toBe(false);
    if (!different.equal) expect(different.reason).toContain("dimensions differ");
    await expect(compareImages(new Uint8Array([1, 2, 3]), input)).rejects.toThrow(/decode failed/);
  });

  it("reports image_unavailable when Bun.Image is missing", async () => {
    const bun = Bun as unknown as { Image?: typeof Bun.Image };
    const original = bun.Image;
    try {
      bun.Image = undefined;
      expect(probeImageSupport()).toMatchObject({
        available: false,
        backend: null,
      });
      const metadata = await getImageMetadata(tinyPng());
      expect(metadata).toEqual({
        ok: false,
        code: "image_unavailable",
        message: "Bun.Image is not available in this runtime",
      });
      const transformed = await resizeImage(tinyPng(), { width: 2 });
      expect(transformed).toMatchObject({
        ok: false,
        code: "image_unavailable",
      });
    } finally {
      bun.Image = original;
    }
  });
});
