import { ironUri } from "./pack-source";

const names = [
  "sleeve",
  "straight",
  "curl",
  "curlGrip",
  "clip",
  "rim",
  "hub",
  "bushing",
  "handle",
  "head",
  "bell",
  "arch",
  "hook",
  "rail",
  "leg",
  "slab",
  "pin",
  "band",
  "wide",
  "ball",
  "digit0",
  "digit1",
  "digit2",
  "digit3",
  "digit4",
  "digit5",
  "digit6",
  "digit7",
  "digit8",
  "digit9",
  "digit.",
] as const;
export type PartName = (typeof names)[number];
/** x, y, z, unit normal, material slot. Shared by all weights and both stages. */
export interface Part {
  data: Float32Array;
  indices: Uint16Array;
}
export type Pack = Record<PartName, Part>;

/** LIM1: named meshes in build.py order. Reject a partial or incompatible
 * download before any of it can enter the GL caches. */
export function unpackIron(bytes: ArrayBuffer): Pack {
  const view = new DataView(bytes);
  if (view.getUint32(0) !== 0x4c494d31) throw Error("Unknown equipment pack");
  const parts = {} as Pack;
  let at = 4;
  for (const name of names) {
    const length = view.getUint8(at);
    const count = view.getUint16(at + 1, true);
    const corners = view.getUint16(at + 3, true);
    at += 5;
    if (
      length !== name.length ||
      !count ||
      !corners ||
      corners % 3 ||
      at + length + 10 * count + 2 * corners > bytes.byteLength
    )
      throw Error(`Invalid equipment part: ${name}`);
    for (const c of name)
      if (view.getUint8(at++) !== c.charCodeAt(0))
        throw Error(`Expected ${name}`);
    const data = new Float32Array(count * 7);
    for (let i = 0; i < data.length; i += 7, at += 10) {
      data[i] = view.getInt16(at, true) / 8192;
      data[i + 1] = view.getInt16(at + 2, true) / 8192;
      data[i + 2] = view.getInt16(at + 4, true) / 8192;
      const nx = view.getInt8(at + 6),
        ny = view.getInt8(at + 7),
        nz = view.getInt8(at + 8);
      const slot = view.getUint8(at + 9);
      if (!(nx || ny || nz) || slot > 10) throw Error(`Bad vertex in ${name}`);
      data[i + 3] = nx / 127;
      data[i + 4] = ny / 127;
      data[i + 5] = nz / 127;
      data[i + 6] = slot;
    }
    const indices = new Uint16Array(corners);
    for (let j = 0; j < corners; j++, at += 2) {
      const k = view.getUint16(at, true);
      if (k >= count) throw Error(`Bad index in ${name}`);
      indices[j] = k;
    }
    parts[name] = { data, indices };
  }
  if (
    at !== bytes.byteLength ||
    parts.band.data.length !== parts.wide.data.length ||
    parts.band.indices.length !== parts.wide.indices.length ||
    parts.band.indices.some((v, i) => v !== parts.wide.indices[i])
  )
    throw Error("Incompatible equipment pack");
  return parts;
}

let loaded: Pack | null = null;
let pending: Promise<Pack> | null = null;
export const ironPack = () => loaded;

async function readPack() {
  const uri = ironUri();
  if (!uri) throw Error("Missing equipment URI");
  const response = await fetch(uri);
  if (!response.ok) throw Error(`Equipment fetch: ${response.status}`);
  return unpackIron(await response.arrayBuffer());
}

/** A failed fetch leaves the built-in shapes in place. Retry on reattach. */
export function loadIron(): Promise<Pack> {
  if (loaded) return Promise.resolve(loaded);
  pending ??= readPack()
    .then((pack) => {
      loaded = pack;
      return pack;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
