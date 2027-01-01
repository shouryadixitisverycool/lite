import type { Uuid } from "./types.ts";
import { utf8Encode } from "./utf8.ts";

/**
 * Fixed UUIDv5 namespace constants. Never change these once data exists.
 */
export const NS_REACTION: Uuid = "4a7c2f91-8b3e-4d15-9c6a-1e5f8a2b7c01";
export const NS_HEVY: Uuid = "7d3e9a14-5c2b-4f86-a1d4-9b6c3e8f2a02";
export const NS_LIBRARY: Uuid = "9f1b6e42-3a7d-4c98-b5e2-4d8a1c7f9e03";
export const NS_EXERCISE_NOTE: Uuid = "4a7c2f91-8b3e-4d15-9c6a-1e5f8a2b7c04";
export const NS_EXERCISE_SETTING: Uuid = "4a7c2f91-8b3e-4d15-9c6a-1e5f8a2b7c05";
export const NS_INBOX_MARK: Uuid = "d5b0c6e2-3f47-4a1e-8c29-7b6e0f94a318";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function uuidToBytes(uuid: Uuid): Uint8Array {
  if (!isValidUuid(uuid)) {
    throw new Error(`Invalid UUID: ${uuid}`);
  }
  const hex = uuid.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesToUuid(bytes: Uint8Array): Uuid {
  if (bytes.length !== 16) {
    throw new Error(`UUID requires 16 bytes, got ${bytes.length}`);
  }
  const h = (idx: number): string => HEX_TABLE[bytes[idx] ?? 0] ?? "00";
  return (
    `${h(0)}${h(1)}${h(2)}${h(3)}-` +
    `${h(4)}${h(5)}-` +
    `${h(6)}${h(7)}-` +
    `${h(8)}${h(9)}-` +
    `${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}`
  );
}

/**
 * Pure TypeScript SHA-1 (FIPS 180-4) used exclusively for RFC 9562 UUIDv5.
 */
export function sha1(data: Uint8Array): Uint8Array {
  const len = data.length;
  const totalLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(data, 0);
  padded[len] = 0x80;

  // Message length in bits as unsigned 64-bit big-endian integer.
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      const val =
        (w[i - 3] ?? 0) ^ (w[i - 8] ?? 0) ^ (w[i - 14] ?? 0) ^ (w[i - 16] ?? 0);
      w[i] = ((val << 1) | (val >>> 31)) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp =
        ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + (w[i] ?? 0)) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const digest = new Uint8Array(20);
  const digestView = new DataView(digest.buffer);
  digestView.setUint32(0, h0, false);
  digestView.setUint32(4, h1, false);
  digestView.setUint32(8, h2, false);
  digestView.setUint32(12, h3, false);
  digestView.setUint32(16, h4, false);
  return digest;
}

/**
 * Generates an RFC 9562 UUIDv5 synchronously using SHA-1 over namespace bytes + UTF-8 name.
 */
export function uuidv5(namespace: Uuid, name: string): Uuid {
  const nsBytes = uuidToBytes(namespace);
  const nameBytes = utf8Encode(name);
  const combined = new Uint8Array(nsBytes.length + nameBytes.length);
  combined.set(nsBytes, 0);
  combined.set(nameBytes, nsBytes.length);

  const hash = sha1(combined);
  const bytes = hash.slice(0, 16);
  // Set version 5 (0101) in high nibble of byte 6.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  // Set RFC 4122 / 9562 variant (10xx) in top two bits of byte 8.
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return bytesToUuid(bytes);
}

/**
 * Reaction row ID: uuidv5(NS_REACTION, "<reactorUserId>:<setId>").
 */
export function reactionId(reactorUserId: Uuid, setId: Uuid): Uuid {
  return uuidv5(
    NS_REACTION,
    `${reactorUserId.toLowerCase()}:${setId.toLowerCase()}`,
  );
}

/**
 * Row ID of a reaction to a whole workout:
 * uuidv5(NS_REACTION, "<reactorUserId>:workout:<workoutId>").
 */
export function workoutReactionId(reactorUserId: Uuid, workoutId: Uuid): Uuid {
  return uuidv5(
    NS_REACTION,
    `${reactorUserId.toLowerCase()}:workout:${workoutId.toLowerCase()}`,
  );
}

/**
 * Row ID of a user's lasting note on an exercise:
 * uuidv5(NS_EXERCISE_NOTE, "<userId>:<exerciseId>"). Two phones that write the
 * first note offline therefore write the same row.
 */
export function exerciseNoteId(userId: Uuid, exerciseId: Uuid): Uuid {
  return uuidv5(
    NS_EXERCISE_NOTE,
    `${userId.toLowerCase()}:${exerciseId.toLowerCase()}`,
  );
}

/**
 * Row ID of how a user does an exercise:
 * uuidv5(NS_EXERCISE_SETTING, "<userId>:<exerciseId>"). Like a lasting note's,
 * it's the same on every phone.
 */
export function exerciseSettingId(userId: Uuid, exerciseId: Uuid): Uuid {
  return uuidv5(
    NS_EXERCISE_SETTING,
    `${userId.toLowerCase()}:${exerciseId.toLowerCase()}`,
  );
}

/** The key that stands for every notification. */
export const INBOX_ALL = "all";

/**
 * Row ID of how far a user has read their notifications:
 * uuidv5(NS_INBOX_MARK, "<userId>:<key>"). The key is `INBOX_ALL` or
 * one notification's `<kind>:<id>`.
 */
export function inboxMarkId(userId: Uuid, key: string): Uuid {
  return uuidv5(NS_INBOX_MARK, `${userId.toLowerCase()}:${key}`);
}

/**
 * Seeded library exercise ID: uuidv5(NS_LIBRARY, freeExerciseDbId).
 */
export function libraryExerciseId(freeExerciseDbId: string): Uuid {
  return uuidv5(NS_LIBRARY, freeExerciseDbId);
}

/**
 * Hevy imported workout ID: uuidv5(NS_HEVY, "<userId>:<start_time>:<title>:<occurrence>").
 * startTime and title must be the raw, untrimmed CSV strings.
 */
export function hevyWorkoutId(
  userId: Uuid,
  startTime: string,
  title: string,
  occurrence: number,
): Uuid {
  return uuidv5(
    NS_HEVY,
    `${userId.toLowerCase()}:${startTime}:${title}:${occurrence}`,
  );
}

/**
 * Hevy imported exercise entry ID: uuidv5(NS_HEVY, "<workoutId>:<n>").
 */
export function hevyExerciseEntryId(workoutId: Uuid, entryIndex: number): Uuid {
  return uuidv5(NS_HEVY, `${workoutId.toLowerCase()}:${entryIndex}`);
}

/**
 * Hevy imported set ID: uuidv5(NS_HEVY, "<entryId>:<set_index>") or
 * uuidv5(NS_HEVY, "<entryId>:<set_index>#<k>") for duplicate set_index values (k >= 1).
 */
export function hevySetId(
  entryId: Uuid,
  setIndex: string,
  duplicateOccurrence = 0,
): Uuid {
  const suffix =
    duplicateOccurrence > 0 ? `${setIndex}#${duplicateOccurrence}` : setIndex;
  return uuidv5(NS_HEVY, `${entryId.toLowerCase()}:${suffix}`);
}

/**
 * Hevy imported custom exercise ID: uuidv5(NS_HEVY, "<userId>:custom:<exercise_title>").
 * exerciseTitle must be the raw, untrimmed CSV string.
 */
export function hevyCustomExerciseId(
  userId: Uuid,
  exerciseTitle: string,
): Uuid {
  return uuidv5(NS_HEVY, `${userId.toLowerCase()}:custom:${exerciseTitle}`);
}

export interface Uuidv7Options {
  now?: () => number;
  getRandomBytes?: (length: number) => Uint8Array;
}

interface CryptoLike {
  getRandomValues: (array: Uint8Array) => Uint8Array;
}

function defaultGetRandomBytes(length: number): Uint8Array {
  const g = globalThis as unknown as { crypto?: CryptoLike };
  if (!g.crypto || typeof g.crypto.getRandomValues !== "function") {
    throw new Error(
      "globalThis.crypto.getRandomValues is unavailable; pass a custom getRandomBytes implementation.",
    );
  }
  const bytes = new Uint8Array(length);
  g.crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Creates a monotonic RFC 9562 UUIDv7 generator.
 * Calls within the same millisecond increment the 12-bit rand_a counter so IDs stay strictly ordered.
 */
export function createUuidv7Generator(options: Uuidv7Options = {}): () => Uuid {
  const now = options.now ?? (() => Date.now());
  const getRandomBytes = options.getRandomBytes ?? defaultGetRandomBytes;

  let lastMs = -1;
  let lastSeq = 0;

  return (): Uuid => {
    const rand = getRandomBytes(10);
    let ms = Math.floor(now());

    let seq: number;
    if (ms > lastMs) {
      // Seed 12-bit sequence with top bit cleared to leave headroom for monotonic bursts.
      seq = (((rand[0] ?? 0) & 0x07) << 8) | (rand[1] ?? 0);
      lastMs = ms;
      lastSeq = seq;
    } else {
      ms = lastMs;
      seq = lastSeq + 1;
      if (seq > 0x0fff) {
        ms += 1;
        lastMs = ms;
        seq = 0;
      }
      lastSeq = seq;
    }

    const bytes = new Uint8Array(16);
    // 48-bit big-endian Unix timestamp in milliseconds.
    bytes[0] = Math.floor(ms / 0x10000000000) & 0xff;
    bytes[1] = Math.floor(ms / 0x100000000) & 0xff;
    bytes[2] = (ms >>> 24) & 0xff;
    bytes[3] = (ms >>> 16) & 0xff;
    bytes[4] = (ms >>> 8) & 0xff;
    bytes[5] = ms & 0xff;

    // Version 7 (0111) + 12-bit monotonic rand_a.
    bytes[6] = 0x70 | ((seq >>> 8) & 0x0f);
    bytes[7] = seq & 0xff;

    // Variant 10xx + 62-bit rand_b.
    bytes[8] = ((rand[2] ?? 0) & 0x3f) | 0x80;
    bytes[9] = rand[3] ?? 0;
    bytes[10] = rand[4] ?? 0;
    bytes[11] = rand[5] ?? 0;
    bytes[12] = rand[6] ?? 0;
    bytes[13] = rand[7] ?? 0;
    bytes[14] = rand[8] ?? 0;
    bytes[15] = rand[9] ?? 0;

    return bytesToUuid(bytes);
  };
}

const defaultUuidv7 = createUuidv7Generator();

/**
 * Generates an RFC 9562 UUIDv7.
 * Without options, uses a shared monotonic generator backed by globalThis.crypto.getRandomValues.
 * Passing custom options creates a one-shot generator; call `createUuidv7Generator(options)`
 * when you need monotonicity with a custom clock or RNG.
 */
export function uuidv7(options?: Uuidv7Options): Uuid {
  if (!options) {
    return defaultUuidv7();
  }
  return createUuidv7Generator(options)();
}
