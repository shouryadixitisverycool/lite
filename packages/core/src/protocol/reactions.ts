import type { OpenString } from "./types.ts";

/**
 * The reactions the server accepts, in the order to offer them. Keep in step
 * with isValidReactionEmoji in server/internal/sync/validate.go.
 */
export const REACTION_EMOJI = [
  "👏",
  "🔥",
  "💪",
  "\u2764\ufe0f",
  "😂",
  "🤯",
] as const;

export type ReactionEmoji = (typeof REACTION_EMOJI)[number];

/** What a reaction without an emoji means, including every one from before they had one. */
export const DEFAULT_REACTION_EMOJI: ReactionEmoji = "👏";

const MAX_EMOJI_UNITS = 16;

function isEmojiCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x2190 && cp <= 0x23ff) ||
    (cp >= 0x2500 && cp <= 0x2bff)
  );
}

/**
 * What to draw for a reaction. A newer server may allow emoji this build
 * doesn't know. They're drawn as they are if they're made of emoji characters
 * only. Anything else falls back to the clap, so a reaction can never put text
 * on screen.
 */
export function displayReactionEmoji(
  emoji: OpenString<ReactionEmoji> | null | undefined,
): string {
  if (!emoji || emoji.length > MAX_EMOJI_UNITS) return DEFAULT_REACTION_EMOJI;
  let hasEmoji = false;
  for (const char of emoji) {
    const cp = char.codePointAt(0) ?? 0;
    // Zero-width joiner and variation selector 16 only join or style emoji.
    if (cp === 0x200d || cp === 0xfe0f) continue;
    if (!isEmojiCodePoint(cp)) return DEFAULT_REACTION_EMOJI;
    hasEmoji = true;
  }
  return hasEmoji ? emoji : DEFAULT_REACTION_EMOJI;
}
