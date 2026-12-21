import type { OpenString, Uuid } from "../protocol/types.ts";
import type { ExerciseItem } from "./catalog.ts";
import {
  type Equipment,
  equipmentLabel,
  type Muscle,
  muscleLabel,
} from "./taxonomy.ts";

export interface ExerciseSearchFilter {
  /** Free-text search query (case-insensitive, punctuation-tolerant, multi-token). */
  query?: string | undefined;
  /** Filter to exercises targeting this muscle (primary ranked ahead of secondary). */
  muscle?: OpenString<Muscle> | null | undefined;
  /** Filter to exercises with this exact equipment value. */
  equipment?: OpenString<Equipment> | null | undefined;
  /** Only include custom exercises (`source === "custom"`). Defaults to `false`. */
  customOnly?: boolean | undefined;
  /** Include archived custom exercises. Defaults to `false`. */
  includeArchived?: boolean | undefined;
  /** Include hidden library exercises. Defaults to `false`. */
  includeHidden?: boolean | undefined;
  /**
   * Ordered list of recently used exercise IDs (most recent first). Surfaces
   * recent exercises at the top when `query` is empty and breaks ties within
   * the same search-rank tier.
   */
  recentIds?: readonly Uuid[] | undefined;
}

interface SearchIndexEntry {
  nameLower: string;
  nameNorm: string;
  nameCompact: string;
  nameWords: readonly string[];
  /** Character offsets in `nameCompact` where each word starts. */
  nameCompactWordStarts: readonly number[];
  primaryMetaNorm: string;
  primaryMetaCompact: string;
  secondaryMetaNorm: string;
  secondaryMetaCompact: string;
  /** Combined haystack for fast single-pass rejection of non-matching tokens. */
  allNorm: string;
  allCompact: string;
}

const INDEX_CACHE = new WeakMap<ExerciseItem, SearchIndexEntry>();

const LATIN_COMBINING_MARKS_RE = /[\u0300-\u036f]+/g;
const NON_WORD_RE = /[^\p{L}\p{N}\p{M}]+/gu;

/**
 * Normalizes text into lowercase space-separated Unicode letter/number tokens.
 * Folds Latin combining diacritics (e.g. `"Développé"` -> `"developpe"`) while
 * preserving non-Latin scripts such as CJK, Hangul, Kana, Cyrillic, and
 * Devanagari.
 */
export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(LATIN_COMBINING_MARKS_RE, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(NON_WORD_RE, " ")
    .trim();
}

function compactText(normalized: string): string {
  return normalized.replace(/ /g, "");
}

function buildMetaFields(values: readonly string[]): {
  norm: string;
  compact: string;
} {
  const unique = new Set<string>();
  for (const v of values) {
    const norm = normalizeSearchText(v);
    if (norm.length > 0) unique.add(norm);
  }
  const parts = Array.from(unique);
  return {
    norm: parts.join(" "),
    compact: parts.map(compactText).join(" "),
  };
}

function getIndexEntry(item: ExerciseItem): SearchIndexEntry {
  const cached = INDEX_CACHE.get(item);
  if (cached) return cached;

  const nameLower = item.name.toLowerCase();
  const nameNorm = normalizeSearchText(item.name);
  const nameWords = nameNorm.length > 0 ? nameNorm.split(" ") : [];
  const nameCompactWordStarts: number[] = [];
  let offset = 0;
  for (const word of nameWords) {
    nameCompactWordStarts.push(offset);
    offset += word.length;
  }
  const nameCompact = nameWords.join("");

  const primaryParts: string[] = [];
  for (const m of item.primaryMuscles) {
    primaryParts.push(m, muscleLabel(m));
  }
  if (item.equipment !== null) {
    primaryParts.push(item.equipment, equipmentLabel(item.equipment));
  }
  const primaryMeta = buildMetaFields(primaryParts);

  const secondaryParts: string[] = [];
  for (const m of item.secondaryMuscles) {
    secondaryParts.push(m, muscleLabel(m));
  }
  const secondaryMeta = buildMetaFields(secondaryParts);

  const entry: SearchIndexEntry = {
    nameLower,
    nameNorm,
    nameCompact,
    nameWords,
    nameCompactWordStarts,
    primaryMetaNorm: primaryMeta.norm,
    primaryMetaCompact: primaryMeta.compact,
    secondaryMetaNorm: secondaryMeta.norm,
    secondaryMetaCompact: secondaryMeta.compact,
    allNorm: `${nameNorm} ${primaryMeta.norm} ${secondaryMeta.norm}`,
    allCompact: `${nameCompact} ${primaryMeta.compact} ${secondaryMeta.compact}`,
  };
  INDEX_CACHE.set(item, entry);
  return entry;
}

function hasWordPrefix(words: readonly string[], token: string): boolean {
  for (let i = 0; i < words.length; i++) {
    if ((words[i] as string).startsWith(token)) return true;
  }
  return false;
}

function matchesCompactAtWordStart(
  compact: string,
  wordStarts: readonly number[],
  needle: string,
): boolean {
  if (needle.length === 0) return false;
  let from = 0;
  while (from <= compact.length - needle.length) {
    const idx = compact.indexOf(needle, from);
    if (idx === -1) return false;
    if (wordStarts.includes(idx)) return true;
    from = idx + 1;
  }
  return false;
}

/**
 * Computes query match rank (lower is better), or `-1` when no match:
 *   0: exact name match (normalized or compact)
 *   1: name prefix match (normalized or compact)
 *   2: phrase word-boundary match in name (normalized or compact word-start)
 *   3: all query tokens match name at word boundaries
 *   4: name substring / compact match
 *   5: combined match using primary muscles or equipment
 *   6: combined match using secondary muscles
 */
function scoreQuery(
  entry: SearchIndexEntry,
  queryNorm: string,
  spacedQueryNorm: string,
  queryCompact: string,
  queryTokens: readonly string[],
): number {
  // Fast rejection: unless the collapsed query appears in the collapsed name
  // (e.g. "pull up" -> "pullup" matching "Pullups"), every token must appear
  // somewhere across name + muscles + equipment.
  const compactInName = entry.nameCompact.includes(queryCompact);
  if (!compactInName) {
    for (let i = 0; i < queryTokens.length; i++) {
      const token = queryTokens[i] as string;
      if (!entry.allNorm.includes(token) && !entry.allCompact.includes(token)) {
        return -1;
      }
    }
  }

  if (entry.nameNorm === queryNorm || entry.nameCompact === queryCompact) {
    return 0;
  }
  if (
    entry.nameNorm.startsWith(queryNorm) ||
    entry.nameCompact.startsWith(queryCompact)
  ) {
    return 1;
  }
  if (
    entry.nameNorm.includes(spacedQueryNorm) ||
    (compactInName &&
      matchesCompactAtWordStart(
        entry.nameCompact,
        entry.nameCompactWordStarts,
        queryCompact,
      ))
  ) {
    return 2;
  }

  let allNameWordPrefix = true;
  let allNameSubstring = true;
  for (let i = 0; i < queryTokens.length; i++) {
    const token = queryTokens[i] as string;
    if (allNameWordPrefix && !hasWordPrefix(entry.nameWords, token)) {
      allNameWordPrefix = false;
    }
    if (
      allNameSubstring &&
      !entry.nameNorm.includes(token) &&
      !entry.nameCompact.includes(token)
    ) {
      allNameSubstring = false;
    }
  }

  if (allNameWordPrefix) return 3;
  if (allNameSubstring || compactInName) return 4;

  // Multi-field match: every token matched name, primary meta, or secondary meta.
  let usedSecondary = false;
  for (let i = 0; i < queryTokens.length; i++) {
    const token = queryTokens[i] as string;
    if (entry.nameNorm.includes(token) || entry.nameCompact.includes(token)) {
      continue;
    }
    if (
      entry.primaryMetaNorm.includes(token) ||
      entry.primaryMetaCompact.includes(token)
    ) {
      continue;
    }
    if (
      entry.secondaryMetaNorm.includes(token) ||
      entry.secondaryMetaCompact.includes(token)
    ) {
      usedSecondary = true;
      continue;
    }
    return -1;
  }
  return usedSecondary ? 6 : 5;
}

interface ScoredCandidate<T extends ExerciseItem> {
  item: T;
  nameLower: string;
  queryRank: number;
  muscleRank: number;
  recentRank: number;
}

const NOT_RECENT = Number.MAX_SAFE_INTEGER;

/**
 * Pure, fast search and filter over a list of exercises.
 *
 * - Supports case-insensitive multi-token queries normalizing punctuation and
 *   hyphens so `"pull up"`, `"pull-up"`, and `"pullup"` all match.
 * - Ranks query matches: exact > prefix > word-boundary > substring >
 *   primary muscle/equipment > secondary muscle.
 * - Filters by `muscle` (primary ranked ahead of secondary), `equipment`,
 *   `customOnly`, `includeArchived`, and `includeHidden`.
 * - Surfaces `recentIds` at the top when `query` is empty and uses them to
 *   break ties within the same match tier when `query` is non-empty.
 */
export function searchExercises<T extends ExerciseItem>(
  items: readonly T[],
  filter: ExerciseSearchFilter = {},
): T[] {
  const rawQuery = filter.query?.trim() ?? "";
  const queryNorm = rawQuery.length > 0 ? normalizeSearchText(rawQuery) : "";
  if (rawQuery.length > 0 && queryNorm.length === 0) {
    return [];
  }
  const hasQuery = queryNorm.length > 0;
  const spacedQueryNorm = hasQuery ? ` ${queryNorm}` : "";
  const queryCompact = hasQuery ? compactText(queryNorm) : "";
  const queryTokens = hasQuery ? queryNorm.split(" ") : [];

  const muscleFilter =
    filter.muscle !== undefined &&
    filter.muscle !== null &&
    filter.muscle !== ""
      ? filter.muscle
      : null;
  const equipmentFilter =
    filter.equipment !== undefined &&
    filter.equipment !== null &&
    filter.equipment !== ""
      ? filter.equipment
      : null;
  const customOnly = filter.customOnly === true;
  const includeArchived = filter.includeArchived === true;
  const includeHidden = filter.includeHidden === true;

  let recentIndex: Map<Uuid, number> | null = null;
  if (filter.recentIds && filter.recentIds.length > 0) {
    recentIndex = new Map();
    for (let i = 0; i < filter.recentIds.length; i++) {
      const id = filter.recentIds[i] as Uuid;
      if (!recentIndex.has(id)) {
        recentIndex.set(id, i);
      }
    }
  }

  const matched: ScoredCandidate<T>[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i] as T;
    if (customOnly && item.source !== "custom") continue;
    if (!includeArchived && item.archived) continue;
    if (!includeHidden && item.hidden) continue;
    if (equipmentFilter !== null && item.equipment !== equipmentFilter) {
      continue;
    }

    let muscleRank = 0;
    if (muscleFilter !== null) {
      if (item.primaryMuscles.includes(muscleFilter)) {
        muscleRank = 0;
      } else if (item.secondaryMuscles.includes(muscleFilter)) {
        muscleRank = 1;
      } else {
        continue;
      }
    }

    const entry = getIndexEntry(item);
    let queryRank = 0;
    if (hasQuery) {
      queryRank = scoreQuery(
        entry,
        queryNorm,
        spacedQueryNorm,
        queryCompact,
        queryTokens,
      );
      if (queryRank < 0) continue;
    }

    const recentRank = recentIndex?.get(item.id) ?? NOT_RECENT;
    matched.push({
      item,
      nameLower: entry.nameLower,
      queryRank,
      muscleRank,
      recentRank,
    });
  }

  matched.sort((a, b) => {
    if (a.queryRank !== b.queryRank) return a.queryRank - b.queryRank;
    if (a.muscleRank !== b.muscleRank) return a.muscleRank - b.muscleRank;
    if (a.recentRank !== b.recentRank) return a.recentRank - b.recentRank;
    if (hasQuery && a.item.name.length !== b.item.name.length) {
      return a.item.name.length - b.item.name.length;
    }
    if (a.nameLower !== b.nameLower) {
      return a.nameLower < b.nameLower ? -1 : 1;
    }
    if (a.item.name !== b.item.name) {
      return a.item.name < b.item.name ? -1 : 1;
    }
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });

  return matched.map((m) => m.item);
}
