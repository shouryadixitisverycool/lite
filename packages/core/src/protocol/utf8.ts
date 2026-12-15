/**
 * UTF-8 encoding and byte-length helpers in pure TypeScript.
 * Works identically in Node and Hermes without DOM or Node built-in APIs.
 */

const REPLACEMENT_CHAR_BYTES = [0xef, 0xbf, 0xbd] as const;

export function utf8ByteLength(input: string): number {
  let bytes = 0;
  const len = input.length;
  for (let i = 0; i < len; i++) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < len) {
        const next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
          continue;
        }
      }
      // Unpaired high surrogate encodes as U+FFFD (3 bytes).
      bytes += 3;
    } else {
      // BMP code point >= 0x800 or unpaired low surrogate (U+FFFD).
      bytes += 3;
    }
  }
  return bytes;
}

export function utf8Encode(input: string): Uint8Array {
  const out = new Uint8Array(utf8ByteLength(input));
  const len = input.length;
  let offset = 0;

  for (let i = 0; i < len; i++) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      out[offset++] = code;
    } else if (code < 0x800) {
      out[offset++] = 0xc0 | (code >> 6);
      out[offset++] = 0x80 | (code & 0x3f);
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < len) {
        const next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          const cp = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
          out[offset++] = 0xf0 | (cp >> 18);
          out[offset++] = 0x80 | ((cp >> 12) & 0x3f);
          out[offset++] = 0x80 | ((cp >> 6) & 0x3f);
          out[offset++] = 0x80 | (cp & 0x3f);
          i += 1;
          continue;
        }
      }
      out[offset++] = REPLACEMENT_CHAR_BYTES[0];
      out[offset++] = REPLACEMENT_CHAR_BYTES[1];
      out[offset++] = REPLACEMENT_CHAR_BYTES[2];
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out[offset++] = REPLACEMENT_CHAR_BYTES[0];
      out[offset++] = REPLACEMENT_CHAR_BYTES[1];
      out[offset++] = REPLACEMENT_CHAR_BYTES[2];
    } else {
      out[offset++] = 0xe0 | (code >> 12);
      out[offset++] = 0x80 | ((code >> 6) & 0x3f);
      out[offset++] = 0x80 | (code & 0x3f);
    }
  }

  return out;
}
