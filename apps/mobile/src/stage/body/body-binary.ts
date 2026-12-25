import { readBodyBinaryAsset } from "./body-binary-source";
import { VERTEX_COUNT } from "./figure-data";

/** Raw sections unpacked from `assets/stage/body.bin`. */
export interface BodyBinary {
  readonly vertices: Uint8Array;
  readonly change: Uint8Array;
  readonly indices: Uint8Array;
  readonly hairVertices: Uint8Array;
  readonly hairIndices: Uint8Array;
}

/** Little-endian `"LBM1"` magic header. */
const MAGIC = 0x314d424c;
const VERSION = 1;
const HEADER_BYTES = 28;

/**
 * Parses `assets/stage/body.bin` (`"LBM1"`, uint32 version, five uint32 section
 * byte lengths, followed by vertices, change, indices, hairVertices, hairIndices).
 */
export function parseBodyBinary(bytes: Uint8Array): BodyBinary {
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error(`3D mesh asset too small (${bytes.byteLength} bytes).`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES);
  const magic = view.getUint32(0, true);
  if (magic !== MAGIC) {
    throw new Error(`Unexpected 3D mesh magic: 0x${magic.toString(16)}.`);
  }
  const version = view.getUint32(4, true);
  if (version !== VERSION) {
    throw new Error(`Unsupported 3D mesh version: ${version}.`);
  }
  const lengths = [
    view.getUint32(8, true),
    view.getUint32(12, true),
    view.getUint32(16, true),
    view.getUint32(20, true),
    view.getUint32(24, true),
  ] as const;
  const expected =
    HEADER_BYTES +
    lengths[0] +
    lengths[1] +
    lengths[2] +
    lengths[3] +
    lengths[4];
  if (expected !== bytes.byteLength) {
    throw new Error(
      `3D mesh length mismatch: expected ${expected}, got ${bytes.byteLength}.`,
    );
  }
  if (lengths[0] !== VERTEX_COUNT * 24) {
    throw new Error(
      `3D mesh vertices size mismatch: expected ${VERTEX_COUNT * 24}, got ${lengths[0]}.`,
    );
  }
  if (lengths[1] !== VERTEX_COUNT * 11) {
    throw new Error(
      `3D mesh change size mismatch: expected ${VERTEX_COUNT * 11}, got ${lengths[1]}.`,
    );
  }
  if (lengths[3] % 10 !== 0) {
    throw new Error(
      `3D mesh hair vertices size must be a multiple of 10, got ${lengths[3]}.`,
    );
  }
  let offset = HEADER_BYTES;
  const take = (len: number) => {
    const slice = bytes.subarray(offset, offset + len);
    offset += len;
    return slice;
  };
  return {
    vertices: take(lengths[0]),
    change: take(lengths[1]),
    indices: take(lengths[2]),
    hairVertices: take(lengths[3]),
    hairIndices: take(lengths[4]),
  };
}

/**
 * Restores an interleaved vertex buffer that was stored column-by-column with
 * running int16 deltas on the first `int16Cols` columns so APK deflation
 * shrinks it better.
 */
export function unpackVertices(
  src: Uint8Array,
  stride: number,
  int16Cols: number,
): Uint8Array {
  if (
    stride <= 0 ||
    int16Cols < 0 ||
    int16Cols * 2 > stride ||
    src.length % stride !== 0
  ) {
    throw new Error(
      `Invalid packed vertex buffer: length=${src.length}, stride=${stride}, int16Cols=${int16Cols}`,
    );
  }
  const count = src.length / stride;
  const out = new Uint8Array(src.length);
  for (let c = 0; c < int16Cols; c++) {
    let acc = 0;
    const loOff = c * 2 * count;
    const hiOff = loOff + count;
    for (let i = 0; i < count; i++) {
      const delta =
        (src[loOff + i] as number) | ((src[hiOff + i] as number) << 8);
      acc = (acc + delta) & 0xffff;
      const dst = i * stride + c * 2;
      out[dst] = acc & 0xff;
      out[dst + 1] = acc >>> 8;
    }
  }
  for (let k = int16Cols * 2; k < stride; k++) {
    const off = k * count;
    for (let i = 0; i < count; i++) {
      out[i * stride + k] = src[off + i] as number;
    }
  }
  return out;
}

const LOAD_TIMEOUT_MS = 10_000;

let loaded: BodyBinary | null = null;
let pending: Promise<BodyBinary> | null = null;

function readAssetWithTimeout(): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out loading 3D body mesh asset."));
    }, LOAD_TIMEOUT_MS);
    readBodyBinaryAsset().then(
      (raw) => {
        clearTimeout(timer);
        resolve(raw);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function isBodyBinaryLoaded(): boolean {
  return loaded !== null;
}

export function getBodyBinary(): BodyBinary {
  if (!loaded) {
    throw new Error("3D body mesh asset has not been loaded yet.");
  }
  return loaded;
}

/** Loads `assets/stage/body.bin` once on demand. Retries if an earlier attempt failed. */
export function loadBodyBinary(): Promise<BodyBinary> {
  if (loaded) return Promise.resolve(loaded);
  if (!pending) {
    pending = readAssetWithTimeout()
      .then((raw) => {
        loaded = parseBodyBinary(raw);
        return loaded;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** Seeds or clears the in-memory mesh buffer for tests. */
export function seedBodyBinary(bytes: Uint8Array | null): void {
  loaded = bytes ? parseBodyBinary(bytes) : null;
  pending = null;
}
