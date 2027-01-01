import { describe, expect, it } from "vitest";
import {
  bytesToUuid,
  createUuidv7Generator,
  exerciseNoteId,
  exerciseSettingId,
  hevyCustomExerciseId,
  hevyExerciseEntryId,
  hevySetId,
  hevyWorkoutId,
  inboxMarkId,
  isValidUuid,
  libraryExerciseId,
  NS_EXERCISE_NOTE,
  NS_EXERCISE_SETTING,
  NS_HEVY,
  NS_LIBRARY,
  NS_REACTION,
  reactionId,
  sha1,
  utf8ByteLength,
  utf8Encode,
  uuidToBytes,
  uuidv5,
  uuidv7,
} from "../index.ts";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("utf8 helpers", () => {
  it("encodes ASCII, multi-byte BMP, and astral surrogate pairs accurately", () => {
    const samples = [
      { str: "", expectedBytes: 0 },
      { str: "hello", expectedBytes: 5 },
      { str: "café", expectedBytes: 5 }, // c(1) a(1) f(1) é(2)
      { str: "ベンチプレス", expectedBytes: 18 }, // 6 * 3 bytes
      { str: "💪🏋️", expectedBytes: 11 }, // 💪(4) + 🏋(4) + U+FE0F(3)
    ];

    for (const { str, expectedBytes } of samples) {
      expect(utf8ByteLength(str)).toBe(expectedBytes);
      const encoded = utf8Encode(str);
      expect(encoded.length).toBe(expectedBytes);
    }

    // Verify exact bytes for 4-byte emoji U+1F4AA (💪): F0 9F 92 AA
    expect(toHex(utf8Encode("💪"))).toBe("f09f92aa");
  });

  it("replaces lone surrogates with UTF-8 U+FFFD", () => {
    const loneHigh = String.fromCharCode(0xd800);
    const loneLow = String.fromCharCode(0xdc00);
    expect(utf8ByteLength(loneHigh)).toBe(3);
    expect(utf8ByteLength(loneLow)).toBe(3);
    expect(toHex(utf8Encode(loneHigh))).toBe("efbfbd");
    expect(toHex(utf8Encode(loneLow))).toBe("efbfbd");
  });
});

describe("sha1", () => {
  it("matches FIPS 180-4 test vectors including 56-byte and 64-byte block boundaries", () => {
    expect(toHex(sha1(utf8Encode("")))).toBe(
      "da39a3ee5e6b4b0d3255bfef95601890afd80709",
    );
    expect(toHex(sha1(utf8Encode("abc")))).toBe(
      "a9993e364706816aba3e25717850c26c9cd0d89d",
    );
    expect(
      toHex(
        sha1(
          utf8Encode(
            "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
          ),
        ),
      ),
    ).toBe("84983e441c3bd26ebaae4aa1f95129e5e54670f1");
    expect(toHex(sha1(utf8Encode("a".repeat(64))))).toBe(
      "0098ba824b5c16427bd7a1122a5a442a25ec644d",
    );
  });
});

describe("uuidv5 and deterministic IDs", () => {
  const RFC_NS_DNS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

  it("matches official RFC 9562 / RFC 4122 UUIDv5 test vectors", () => {
    expect(uuidv5(RFC_NS_DNS, "www.example.com")).toBe(
      "2ed6657d-e927-568b-95e1-2665a8aea6a2",
    );
    expect(uuidv5(RFC_NS_DNS, "python.org")).toBe(
      "886313e1-3b8a-5372-9b90-0c9aee199e5d",
    );
  });

  it("uses valid, distinct fixed namespace constants", () => {
    expect(isValidUuid(NS_REACTION)).toBe(true);
    expect(isValidUuid(NS_HEVY)).toBe(true);
    expect(isValidUuid(NS_LIBRARY)).toBe(true);
    expect(isValidUuid(NS_EXERCISE_NOTE)).toBe(true);
    expect(isValidUuid(NS_EXERCISE_SETTING)).toBe(true);
    expect(
      new Set([
        NS_REACTION,
        NS_HEVY,
        NS_LIBRARY,
        NS_EXERCISE_NOTE,
        NS_EXERCISE_SETTING,
      ]).size,
    ).toBe(5);
  });

  it("produces deterministic reaction IDs normalized to lowercase UUIDs", () => {
    const userId = "A1B2C3D4-E5F6-7890-ABCD-EF1234567890";
    const setId = "0193C8A1-6D00-7A11-8F3E-0C9B5A1E2F33";
    const id1 = reactionId(userId, setId);
    const id2 = reactionId(userId.toLowerCase(), setId.toLowerCase());
    expect(id1).toBe(id2);
    expect(id1).toBe(
      uuidv5(NS_REACTION, `${userId.toLowerCase()}:${setId.toLowerCase()}`),
    );
    expect(id1[14]).toBe("5");
    expect(["8", "9", "a", "b"]).toContain(id1[19]);
  });

  it("produces the note ID the server checks for", () => {
    // The Go tests check the same pair: see TestExerciseNoteID.
    expect(
      exerciseNoteId(
        "0193C8A1-0000-7000-8000-000000000001",
        "0193C8A1-0000-7000-8000-0000000000AA",
      ),
    ).toBe("f2f4b633-cdfb-59ac-b6ef-e2d347d539d1");
  });

  it("produces the setting ID the server checks for", () => {
    // The Go tests check the same pair: see TestExerciseSettingID.
    expect(
      exerciseSettingId(
        "0193C8A1-0000-7000-8000-000000000001",
        "0193C8A1-0000-7000-8000-0000000000AA",
      ),
    ).toBe("91b1893e-7d49-599f-9e14-893a4e56359b");
  });

  it("produces the inbox mark ID the server checks for", () => {
    // The Go tests check the same pair: see TestInboxMarkID.
    expect(
      inboxMarkId(
        "0193C8A1-0000-7000-8000-000000000001",
        "cheer:0193c8a1-0000-7000-8000-0000000000aa",
      ),
    ).toBe("92dc679f-1963-5524-bf3e-9ae3b43df2a7");
  });

  it("produces deterministic seeded library exercise IDs", () => {
    const id = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
    expect(id).toBe(uuidv5(NS_LIBRARY, "Barbell_Bench_Press_-_Medium_Grip"));
    expect(id).not.toBe(libraryExerciseId("Barbell_Squat"));
  });

  it("produces deterministic Hevy import IDs preserving raw CSV strings", () => {
    const userId = "0193c8a1-0000-7000-8000-000000000001";
    const w0 = hevyWorkoutId(userId, "15 Dec 2026, 09:00", "Push ", 0);
    const w0Trimmed = hevyWorkoutId(userId, "15 Dec 2026, 09:00", "Push", 0);
    const w1 = hevyWorkoutId(userId, "15 Dec 2026, 09:00", "Push ", 1);

    expect(w0).toBe(uuidv5(NS_HEVY, `${userId}:15 Dec 2026, 09:00:Push :0`));
    expect(w0).not.toBe(w0Trimmed);
    expect(w0).not.toBe(w1);

    const e0 = hevyExerciseEntryId(w0, 0);
    expect(e0).toBe(uuidv5(NS_HEVY, `${w0}:0`));

    const s0 = hevySetId(e0, "0");
    const s0Dup1 = hevySetId(e0, "0", 1);
    const s0Dup2 = hevySetId(e0, "0", 2);
    expect(s0).toBe(uuidv5(NS_HEVY, `${e0}:0`));
    expect(s0Dup1).toBe(uuidv5(NS_HEVY, `${e0}:0#1`));
    expect(s0Dup2).toBe(uuidv5(NS_HEVY, `${e0}:0#2`));
    expect(new Set([s0, s0Dup1, s0Dup2]).size).toBe(3);

    const custom = hevyCustomExerciseId(userId, "Cable Fly (Low) ");
    expect(custom).toBe(uuidv5(NS_HEVY, `${userId}:custom:Cable Fly (Low) `));
  });

  it("round-trips UUID bytes and rejects invalid UUID strings", () => {
    const sample = "0193c8a1-7e2f-7b40-9c51-3f0e6d2a4b10";
    expect(bytesToUuid(uuidToBytes(sample))).toBe(sample);
    expect(() => uuidToBytes("not-a-uuid")).toThrow();
    expect(() => bytesToUuid(new Uint8Array(15))).toThrow();
  });
});

describe("uuidv7", () => {
  it("generates valid RFC 9562 UUIDv7 values with monotonic ordering within the same ms", () => {
    let clock = 1_765_790_000_000;
    const nextId = createUuidv7Generator({
      now: () => clock,
      getRandomBytes: (len) => new Uint8Array(len).fill(0x12),
    });

    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      ids.push(nextId());
    }

    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] ?? "";
      expect(isValidUuid(id)).toBe(true);
      expect(id[14]).toBe("7");
      expect(["8", "9", "a", "b"]).toContain(id[19]);
      if (i > 0) {
        expect(id > (ids[i - 1] ?? "")).toBe(true);
      }
    }

    // Clock moving backwards still produces strictly increasing IDs.
    clock -= 5000;
    const afterBackwards = nextId();
    expect(afterBackwards > (ids[ids.length - 1] ?? "")).toBe(true);

    // Clock advancing moves timestamp forward.
    clock = 1_765_790_001_000;
    const nextMsId = nextId();
    expect(nextMsId > afterBackwards).toBe(true);
  });

  it("handles default globalThis.crypto.getRandomValues cleanly", () => {
    const a = uuidv7();
    const b = uuidv7();
    expect(isValidUuid(a)).toBe(true);
    expect(isValidUuid(b)).toBe(true);
    expect(a[14]).toBe("7");
    expect(b > a).toBe(true);
  });
});
