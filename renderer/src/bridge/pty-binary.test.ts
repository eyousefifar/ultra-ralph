import { describe, expect, it } from "vitest";
import {
  MAX_PTY_CHUNK_BYTES,
  MAX_PTY_WRITE_BYTES,
  decodePtyDataFrame,
  decodePtyWriteFrame,
  encodePtyDataFrame,
  encodePtyWriteFrame,
} from "./pty-binary";

describe("pty binary framing", () => {
  it("decodes a server frame with big-endian seq and streamId", () => {
    const raw = new Uint8Array([0, 0, 0, 5, 1, 2, 104, 105]);
    const frame = decodePtyDataFrame(raw);
    expect(frame).not.toBeNull();
    expect(frame!.seq).toBe(5);
    expect(frame!.streamId).toBe(0x0102);
    expect(Array.from(frame!.chunk)).toEqual([104, 105]);
  });

  it("round-trips an encoded server frame from ArrayBuffer input", () => {
    const chunk = new Uint8Array([1, 2, 3, 4]);
    const encoded = encodePtyDataFrame(0xfffffff0, 0x00ff, chunk);
    expect(Array.from(encoded.slice(0, 6))).toEqual([255, 255, 255, 240, 0, 255]);
    const decoded = decodePtyDataFrame(encoded.buffer as ArrayBuffer);
    expect(decoded).toEqual({ seq: 0xfffffff0, streamId: 255, chunk });
  });

  it("drops malformed or oversized server frames", () => {
    expect(decodePtyDataFrame(new Uint8Array([]))).toBeNull();
    expect(decodePtyDataFrame(new Uint8Array([0, 0, 0, 1, 0]))).toBeNull();
    const oversized = new Uint8Array(6 + MAX_PTY_CHUNK_BYTES + 1);
    expect(decodePtyDataFrame(oversized)).toBeNull();
    const max = new Uint8Array(6 + MAX_PTY_CHUNK_BYTES);
    expect(decodePtyDataFrame(max)?.chunk.byteLength).toBe(MAX_PTY_CHUNK_BYTES);
  });

  it("rejects oversized or out-of-range server encodings", () => {
    expect(() => encodePtyDataFrame(1, 1, new Uint8Array(MAX_PTY_CHUNK_BYTES + 1))).toThrow(RangeError);
    expect(() => encodePtyDataFrame(1, 0x10000, new Uint8Array(1))).toThrow(RangeError);
    expect(() => encodePtyDataFrame(-1, 1, new Uint8Array(1))).toThrow(RangeError);
  });

  it("round-trips a client write frame and validates its limits", () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const encoded = encodePtyWriteFrame(0x0102, bytes);
    expect(Array.from(encoded)).toEqual([1, 2, 9, 8, 7]);
    expect(decodePtyWriteFrame(encoded)).toEqual({ streamId: 0x0102, bytes });
    expect(decodePtyWriteFrame(new Uint8Array([1]))).toBeNull();
    expect(decodePtyWriteFrame(new Uint8Array(2 + MAX_PTY_WRITE_BYTES + 1))).toBeNull();
    expect(() => encodePtyWriteFrame(1, new Uint8Array(MAX_PTY_WRITE_BYTES + 1))).toThrow(RangeError);
    expect(() => encodePtyWriteFrame(0x10000, new Uint8Array(1))).toThrow(RangeError);
  });
});
