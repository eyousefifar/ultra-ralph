/**
 * Bun-native image metadata/transform helpers built on `Bun.Image`.
 *
 * Inputs are always bytes (never user-controlled path strings, which would be
 * an arbitrary-file-read primitive in `Bun.Image`), validated against input
 * byte and pixel caps. Every operation returns a discriminated result instead
 * of throwing, so checks can report `image_unavailable`, `invalid_image`,
 * `decode_failed`, `format_unsupported`, etc. without crashing.
 *
 * Pure local processing: no network, no dynamic imports, no eval.
 */

export const IMAGE_DEFAULT_MAX_INPUT_BYTES = 20 * 1024 * 1024;
export const IMAGE_DEFAULT_MAX_PIXELS = 4096 * 4096;
export const IMAGE_DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
export const IMAGE_MAX_DIMENSION = 16_384;

export type ImageFormat = "jpeg" | "png" | "webp" | "heic" | "avif" | "bmp" | "tiff" | "gif";
export type ImageOutputFormat = "png" | "jpeg" | "webp";

export type ImageErrorCode =
  | "image_unavailable"
  | "invalid_input"
  | "invalid_options"
  | "input_too_large"
  | "invalid_image"
  | "decode_failed"
  | "format_unsupported"
  | "encode_failed"
  | "output_too_large";

export type ImageResult<T> = { ok: true; value: T } | { ok: false; code: ImageErrorCode; message: string };

export interface ImageMetadata {
  width: number;
  height: number;
  format: ImageFormat;
}

export interface ImageSupport {
  available: boolean;
  backend: "system" | "bun" | null;
  message?: string;
}

export interface ImageLimits {
  /** Maximum input byte length. Default 20 MiB. */
  maxInputBytes?: number;
  /** Maximum decoded pixels (width * height). Default 4096 * 4096. */
  maxPixels?: number;
}

export interface ResizeSpec {
  width: number;
  height?: number;
  fit?: "fill" | "inside";
  withoutEnlargement?: boolean;
}

export interface TransformImageOptions extends ImageLimits {
  resize?: ResizeSpec;
  /** Output format; when omitted the source format is reused. */
  format?: ImageOutputFormat;
  /** JPEG/WebP quality, 1-100. */
  quality?: number;
  /** PNG zlib compression level, 0-9. */
  pngCompressionLevel?: number;
  /** Maximum output byte length. Default 10 MiB. */
  maxOutputBytes?: number;
}

export interface ResizeImageOptions extends ImageLimits {
  width: number;
  height?: number;
  fit?: "fill" | "inside";
  withoutEnlargement?: boolean;
  format?: ImageOutputFormat;
  quality?: number;
  pngCompressionLevel?: number;
  maxOutputBytes?: number;
}

export interface EncodedImage {
  bytes: Uint8Array;
  width: number;
  height: number;
  format: ImageFormat;
}

interface ResolvedImageLimits {
  maxInputBytes: number;
  maxPixels: number;
  maxOutputBytes: number;
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return resolved;
}

function resolveLimits(options: ImageLimits & { maxOutputBytes?: number } = {}): ResolvedImageLimits {
  return {
    maxInputBytes: positiveInt(options.maxInputBytes, IMAGE_DEFAULT_MAX_INPUT_BYTES, "maxInputBytes"),
    maxPixels: positiveInt(options.maxPixels, IMAGE_DEFAULT_MAX_PIXELS, "maxPixels"),
    maxOutputBytes: positiveInt(options.maxOutputBytes, IMAGE_DEFAULT_MAX_OUTPUT_BYTES, "maxOutputBytes"),
  };
}

/** Detect `Bun.Image` availability and the active process-wide backend. */
export function probeImageSupport(): ImageSupport {
  if (typeof Bun === "undefined" || typeof Bun.Image !== "function") {
    return {
      available: false,
      backend: null,
      message: "Bun.Image is not available in this runtime",
    };
  }
  let backend: "system" | "bun" = "system";
  try {
    const current = Bun.Image.backend;
    if (current === "bun" || current === "system") backend = current;
  } catch {
    /* use default metadata */
  }
  return { available: true, backend };
}

function failure<T>(code: ImageErrorCode, message: string): ImageResult<T> {
  return { ok: false, code, message };
}

function mapImageError(error: unknown, fallback: ImageErrorCode): { code: ImageErrorCode; message: string } {
  const errorCode = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (errorCode === "ERR_IMAGE_UNKNOWN_FORMAT") {
    return {
      code: "invalid_image",
      message: `unrecognized or invalid image data: ${message}`,
    };
  }
  if (errorCode === "ERR_IMAGE_DECODE_FAILED") {
    return {
      code: "decode_failed",
      message: `image could not be decoded: ${message}`,
    };
  }
  if (errorCode === "ERR_IMAGE_FORMAT_UNSUPPORTED") {
    return {
      code: "format_unsupported",
      message: `image format is not supported on this platform: ${message}`,
    };
  }
  if (errorCode === "ERR_IMAGE_TOO_LARGE" || /maxPixels|too large|maximum pixel/i.test(message)) {
    return {
      code: "input_too_large",
      message: `image exceeds configured limits: ${message}`,
    };
  }
  return { code: fallback, message };
}

function validateInput(input: unknown, limits: ResolvedImageLimits): ImageResult<Uint8Array> {
  if (!(input instanceof Uint8Array)) {
    return failure("invalid_input", "image input must be a Uint8Array");
  }
  if (input.byteLength === 0) {
    return failure("invalid_input", "image input is empty");
  }
  if (input.byteLength > limits.maxInputBytes) {
    return failure(
      "input_too_large",
      `image input is ${input.byteLength} bytes, above the ${limits.maxInputBytes} byte cap`,
    );
  }
  return { ok: true, value: input };
}

/**
 * Read `{ width, height, format }` from image bytes without full pixel decode.
 * Returns a typed failure for unavailable runtime, oversized input or invalid
 * image data.
 */
export async function getImageMetadata(
  input: Uint8Array,
  options: ImageLimits = {},
): Promise<ImageResult<ImageMetadata>> {
  let limits: ResolvedImageLimits;
  try {
    limits = resolveLimits(options);
  } catch (error) {
    return failure("invalid_options", error instanceof Error ? error.message : String(error));
  }
  const support = probeImageSupport();
  if (!support.available) return failure("image_unavailable", support.message ?? "Bun.Image is not available");
  const validated = validateInput(input, limits);
  if (!validated.ok) return validated;

  try {
    const image = new Bun.Image(validated.value, {
      maxPixels: limits.maxPixels,
      autoOrient: true,
    });
    const metadata = await image.metadata();
    if (
      !metadata ||
      !Number.isFinite(metadata.width) ||
      !Number.isFinite(metadata.height) ||
      metadata.width < 1 ||
      metadata.height < 1
    ) {
      return failure("invalid_image", "image metadata is missing valid dimensions");
    }
    if (metadata.width * metadata.height > limits.maxPixels) {
      return failure(
        "input_too_large",
        `image is ${metadata.width}x${metadata.height}, above the ${limits.maxPixels} pixel cap`,
      );
    }
    return {
      ok: true,
      value: {
        width: metadata.width,
        height: metadata.height,
        format: metadata.format as ImageFormat,
      },
    };
  } catch (error) {
    const mapped = mapImageError(error, "decode_failed");
    return failure(mapped.code, mapped.message);
  }
}

function validateTransformOptions(options: TransformImageOptions): ImageResult<{
  limits: ResolvedImageLimits;
  resize?: Required<Pick<ResizeSpec, "width">> & ResizeSpec;
  format?: ImageOutputFormat;
  quality?: number;
  pngCompressionLevel?: number;
}> {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    return failure("invalid_options", "image options must be an object");
  }
  let limits: ResolvedImageLimits;
  try {
    limits = resolveLimits(options);
  } catch (error) {
    return failure("invalid_options", error instanceof Error ? error.message : String(error));
  }
  const { resize, format, quality, pngCompressionLevel } = options;
  if (format !== undefined && format !== "png" && format !== "jpeg" && format !== "webp") {
    return failure("invalid_options", `unsupported output format ${JSON.stringify(format)}`);
  }
  if (quality !== undefined) {
    if (!Number.isSafeInteger(quality) || quality < 1 || quality > 100) {
      return failure("invalid_options", "quality must be an integer from 1 to 100");
    }
  }
  if (pngCompressionLevel !== undefined) {
    if (!Number.isSafeInteger(pngCompressionLevel) || pngCompressionLevel < 0 || pngCompressionLevel > 9) {
      return failure("invalid_options", "pngCompressionLevel must be an integer from 0 to 9");
    }
  }
  if (resize !== undefined) {
    if (typeof resize !== "object" || resize === null) {
      return failure("invalid_options", "resize must be an object");
    }
    const { width, height, fit, withoutEnlargement } = resize;
    if (!Number.isSafeInteger(width) || width < 1 || width > IMAGE_MAX_DIMENSION) {
      return failure("invalid_options", `resize.width must be an integer from 1 to ${IMAGE_MAX_DIMENSION}`);
    }
    if (height !== undefined && (!Number.isSafeInteger(height) || height < 1 || height > IMAGE_MAX_DIMENSION)) {
      return failure("invalid_options", `resize.height must be an integer from 1 to ${IMAGE_MAX_DIMENSION}`);
    }
    if (fit !== undefined && fit !== "fill" && fit !== "inside") {
      return failure("invalid_options", `resize.fit must be "fill" or "inside"`);
    }
    if (withoutEnlargement !== undefined && typeof withoutEnlargement !== "boolean") {
      return failure("invalid_options", "resize.withoutEnlargement must be a boolean");
    }
    if (height !== undefined && width * height > limits.maxPixels) {
      return failure(
        "invalid_options",
        `requested resize ${width}x${height} exceeds the ${limits.maxPixels} pixel cap`,
      );
    }
    return {
      ok: true,
      value: {
        limits,
        resize: {
          width,
          ...(height !== undefined ? { height } : {}),
          ...(fit !== undefined ? { fit } : {}),
          ...(withoutEnlargement !== undefined ? { withoutEnlargement } : {}),
        },
        ...(format !== undefined ? { format } : {}),
        ...(quality !== undefined ? { quality } : {}),
        ...(pngCompressionLevel !== undefined ? { pngCompressionLevel } : {}),
      },
    };
  }
  return {
    ok: true,
    value: {
      limits,
      ...(format !== undefined ? { format } : {}),
      ...(quality !== undefined ? { quality } : {}),
      ...(pngCompressionLevel !== undefined ? { pngCompressionLevel } : {}),
    },
  };
}

/**
 * Decode, optionally resize/convert, and re-encode image bytes in memory.
 * Returns typed failures for invalid data, unsupported codecs and cap breaches.
 */
export async function transformImage(
  input: Uint8Array,
  options: TransformImageOptions = {},
): Promise<ImageResult<EncodedImage>> {
  const parsed = validateTransformOptions(options);
  if (!parsed.ok) return parsed;
  const { limits, resize, format, quality, pngCompressionLevel } = parsed.value;
  const support = probeImageSupport();
  if (!support.available) return failure("image_unavailable", support.message ?? "Bun.Image is not available");
  const validated = validateInput(input, limits);
  if (!validated.ok) return validated;

  try {
    const source = new Bun.Image(validated.value, {
      maxPixels: limits.maxPixels,
      autoOrient: true,
    });
    const metadata = await source.metadata();
    if (!metadata || metadata.width < 1 || metadata.height < 1) {
      return failure("invalid_image", "image metadata is missing valid dimensions");
    }
    if (metadata.width * metadata.height > limits.maxPixels) {
      return failure(
        "input_too_large",
        `image is ${metadata.width}x${metadata.height}, above the ${limits.maxPixels} pixel cap`,
      );
    }
    if (resize !== undefined && resize.height === undefined) {
      const outputWidth = resize.withoutEnlargement ? Math.min(resize.width, metadata.width) : resize.width;
      const estimatedHeight = Math.max(1, Math.round((metadata.height * outputWidth) / metadata.width));
      if (outputWidth * estimatedHeight > limits.maxPixels) {
        return failure("input_too_large", `resized image would exceed the ${limits.maxPixels} pixel cap`);
      }
    }

    const pipeline = new Bun.Image(validated.value, {
      maxPixels: limits.maxPixels,
      autoOrient: true,
    });
    if (resize !== undefined) {
      const resizeOptions: Bun.Image.ResizeOptions = {
        ...(resize.fit !== undefined ? { fit: resize.fit } : {}),
        ...(resize.withoutEnlargement !== undefined ? { withoutEnlargement: resize.withoutEnlargement } : {}),
      };
      pipeline.resize(resize.width, resize.height, resizeOptions);
    }
    const outputFormat: ImageFormat =
      format ??
      (metadata.format === "png" || metadata.format === "jpeg" || metadata.format === "webp"
        ? (metadata.format as ImageFormat)
        : "png");
    if (format === "png") {
      pipeline.png(pngCompressionLevel !== undefined ? { compressionLevel: pngCompressionLevel } : undefined);
    } else if (format === "jpeg") {
      pipeline.jpeg(quality !== undefined ? { quality } : undefined);
    } else if (format === "webp") {
      pipeline.webp(quality !== undefined ? { quality } : undefined);
    } else if (format === undefined && outputFormat === "png" && pngCompressionLevel !== undefined) {
      pipeline.png({ compressionLevel: pngCompressionLevel });
    } else if (format === undefined && quality !== undefined && outputFormat === "webp") {
      pipeline.webp({ quality });
    } else if (format === undefined && quality !== undefined && outputFormat === "jpeg") {
      pipeline.jpeg({ quality });
    }

    const bytes = await pipeline.bytes();
    if (bytes.byteLength > limits.maxOutputBytes) {
      return failure(
        "output_too_large",
        `encoded image is ${bytes.byteLength} bytes, above the ${limits.maxOutputBytes} byte cap`,
      );
    }
    return {
      ok: true,
      value: {
        bytes,
        width: pipeline.width > 0 ? pipeline.width : (resize?.width ?? metadata.width),
        height: pipeline.height > 0 ? pipeline.height : (resize?.height ?? metadata.height),
        format: outputFormat,
      },
    };
  } catch (error) {
    const mapped = mapImageError(error, "encode_failed");
    return failure(mapped.code, mapped.message);
  }
}

/** Convenience wrapper around `transformImage` for resize/convert checks. */
export async function resizeImage(input: Uint8Array, options: ResizeImageOptions): Promise<ImageResult<EncodedImage>> {
  if (typeof options !== "object" || options === null) {
    return failure("invalid_options", "resize options must be an object");
  }
  const { width, height, fit, withoutEnlargement, format, quality, pngCompressionLevel, ...limits } = options;
  return transformImage(input, {
    ...limits,
    resize: {
      width,
      ...(height !== undefined ? { height } : {}),
      ...(fit !== undefined ? { fit } : {}),
      ...(withoutEnlargement !== undefined ? { withoutEnlargement } : {}),
    },
    ...(format !== undefined ? { format } : {}),
    ...(quality !== undefined ? { quality } : {}),
    ...(pngCompressionLevel !== undefined ? { pngCompressionLevel } : {}),
  });
}

export type ImageComparison =
  | { equal: true; left: ImageMetadata; right: ImageMetadata }
  | { equal: false; left: ImageMetadata; right: ImageMetadata; reason: string };

/**
 * Compare two images by decoding both and re-encoding as deterministic PNG
 * bytes. Throws an Error when either input cannot be decoded/encoded so callers
 * can report an explicit decode failure rather than a silent mismatch.
 */
export async function compareImages(leftBytes: Uint8Array, rightBytes: Uint8Array): Promise<ImageComparison> {
  const [left, right] = await Promise.all([getImageMetadata(leftBytes), getImageMetadata(rightBytes)]);
  if (!left.ok) throw new Error(`image decode failed: ${left.message}`);
  if (!right.ok) throw new Error(`image decode failed: ${right.message}`);
  if (left.value.width !== right.value.width || left.value.height !== right.value.height) {
    return {
      equal: false,
      left: left.value,
      right: right.value,
      reason: `dimensions differ (${left.value.width}x${left.value.height} vs ${right.value.width}x${right.value.height})`,
    };
  }
  const [leftPng, rightPng] = await Promise.all([
    transformImage(leftBytes, { format: "png", pngCompressionLevel: 9 }),
    transformImage(rightBytes, { format: "png", pngCompressionLevel: 9 }),
  ]);
  if (!leftPng.ok) throw new Error(`image encode failed: ${leftPng.message}`);
  if (!rightPng.ok) throw new Error(`image encode failed: ${rightPng.message}`);
  const a = leftPng.value.bytes;
  const b = rightPng.value.bytes;
  if (a.byteLength === b.byteLength) {
    let same = true;
    for (let index = 0; index < a.byteLength; index += 1) {
      if (a[index] !== b[index]) {
        same = false;
        break;
      }
    }
    if (same) return { equal: true, left: left.value, right: right.value };
  }
  return {
    equal: false,
    left: left.value,
    right: right.value,
    reason: "pixel content differs",
  };
}
