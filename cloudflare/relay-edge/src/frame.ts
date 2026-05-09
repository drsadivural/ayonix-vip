/**
 * Wire format for a single relay frame (gateway → DO → viewers):
 *   [u32 ts_ms LE][u32 seq LE][u16 fps LE][u16 codec_len LE][codec utf8][payload]
 *
 * The Python gateway's `_frame_envelope()` MUST stay byte-identical with
 * `encodeFrame()` here — both are covered by tests in this folder and in
 * `gateway/tests/test_relay_frame.py`.
 */

export interface FrameHeader {
  ts_ms: number;
  seq: number;
  fps: number;
  codec: string;
}

export interface DecodedFrame extends FrameHeader {
  payload: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function encodeFrame(header: FrameHeader, payload: Uint8Array): Uint8Array {
  const codec = enc.encode(header.codec);
  const out = new Uint8Array(4 + 4 + 2 + 2 + codec.length + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, header.ts_ms >>> 0, true);
  dv.setUint32(4, header.seq >>> 0, true);
  dv.setUint16(8, header.fps & 0xffff, true);
  dv.setUint16(10, codec.length & 0xffff, true);
  out.set(codec, 12);
  out.set(payload, 12 + codec.length);
  return out;
}

export function decodeFrame(buf: Uint8Array): DecodedFrame {
  if (buf.byteLength < 12) throw new Error("frame too short");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ts_ms = dv.getUint32(0, true);
  const seq = dv.getUint32(4, true);
  const fps = dv.getUint16(8, true);
  const codec_len = dv.getUint16(10, true);
  if (buf.byteLength < 12 + codec_len) throw new Error("frame truncated codec");
  const codec = dec.decode(buf.subarray(12, 12 + codec_len));
  const payload = buf.subarray(12 + codec_len);
  return { ts_ms, seq, fps, codec, payload };
}