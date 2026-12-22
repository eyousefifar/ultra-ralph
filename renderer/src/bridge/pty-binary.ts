/**
 * Binary framing for the `/v1/pty` WebSocket.
 *
 * Server -> client chunk: `[u32 BE seq][u16 BE streamId][chunk bytes]`
 * Client -> server write: `[u16 BE streamId][write bytes]`
 *
 * No base64 anywhere on this path. Oversized writes throw on encode; malformed
 * or oversized incoming frames decode to `null` so the caller drops them.
 */

export const MAX_PTY_CHUNK_BYTES = 262_144;
export const MAX_PTY_WRITE_BYTES = 65_536;
export const PTY_DATA_HEADER_BYTES = 6;
export const PTY_WRITE_HEADER_BYTES = 2;

export interface PtyDataFrame {
  seq: number;
  streamId: number;
  chunk: Uint8Array;
}

export interface PtyWriteFrame {
  streamId: number;
  bytes: Uint8Array;
}

function isUint16(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffff;
}

function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function toBytes(input: Uint8Array | ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError("pty frame must be binary");
}

export function encodePtyDataFrame(seq: number, streamId: number, chunk: Uint8Array): Uint8Array {
  if (!isUint32(seq)) throw new RangeError("pty data seq must be a uint32");
  if (!isUint16(streamId)) throw new RangeError("pty streamId must be a uint16");
  if (chunk.byteLength > MAX_PTY_CHUNK_BYTES) throw new RangeError("pty chunk exceeds 256 KB");
  const frame = new Uint8Array(PTY_DATA_HEADER_BYTES + chunk.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, seq, false);
  view.setUint16(4, streamId, false);
  frame.set(chunk, PTY_DATA_HEADER_BYTES);
  return frame;
}

/** Decode a server PTY chunk frame. Returns null on short or oversized frames. */
export function decodePtyDataFrame(input: Uint8Array | ArrayBuffer | ArrayBufferView): PtyDataFrame | null {
  const bytes = toBytes(input);
  if (bytes.byteLength < PTY_DATA_HEADER_BYTES) return null;
  const payloadLength = bytes.byteLength - PTY_DATA_HEADER_BYTES;
  if (payloadLength > MAX_PTY_CHUNK_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = view.getUint32(0, false);
  const streamId = view.getUint16(4, false);
  return { seq, streamId, chunk: bytes.slice(PTY_DATA_HEADER_BYTES) };
}

export function encodePtyWriteFrame(streamId: number, bytes: Uint8Array): Uint8Array {
  if (!isUint16(streamId)) throw new RangeError("pty streamId must be a uint16");
  if (bytes.byteLength > MAX_PTY_WRITE_BYTES) throw new RangeError("pty write exceeds 64 KB");
  const frame = new Uint8Array(PTY_WRITE_HEADER_BYTES + bytes.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint16(0, streamId, false);
  frame.set(bytes, PTY_WRITE_HEADER_BYTES);
  return frame;
}

/** Decode a client write frame. Returns null on short or oversized frames. */
export function decodePtyWriteFrame(input: Uint8Array | ArrayBuffer | ArrayBufferView): PtyWriteFrame | null {
  const bytes = toBytes(input);
  if (bytes.byteLength < PTY_WRITE_HEADER_BYTES) return null;
  const payloadLength = bytes.byteLength - PTY_WRITE_HEADER_BYTES;
  if (payloadLength > MAX_PTY_WRITE_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const streamId = view.getUint16(0, false);
  return { streamId, bytes: bytes.slice(PTY_WRITE_HEADER_BYTES) };
}

export const encodeServerPtyFrame = encodePtyDataFrame;
export const decodeServerPtyFrame = decodePtyDataFrame;
export const decodeServerFrame = decodePtyDataFrame;
export const encodeClientFrame = encodePtyWriteFrame;
export const decodeClientFrame = decodePtyWriteFrame;
