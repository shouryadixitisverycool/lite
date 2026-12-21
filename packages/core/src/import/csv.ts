import type { HevyCsvRow } from "./types.ts";

/**
 * Required Hevy CSV columns common to both metric and imperial exports.
 * Weight (`weight_kg` or `weight_lbs`) and distance (`distance_km` or
 * `distance_miles`) are validated separately so imperial exports without
 * metric columns work seamlessly.
 */
export const REQUIRED_HEVY_BASE_COLUMNS = [
  "title",
  "start_time",
  "end_time",
  "description",
  "exercise_title",
  "superset_id",
  "exercise_notes",
  "set_index",
  "set_type",
  "reps",
  "duration_seconds",
  "rpe",
] as const;

export type HevyCsvErrorCode =
  | "empty"
  | "missing_columns"
  | "duplicate_header"
  | "unterminated_quote"
  | "invalid_quote"
  | "column_count_mismatch";

export interface HevyCsvFormatErrorInit {
  code: HevyCsvErrorCode;
  message: string;
  /** 1-based line number in the CSV text, when applicable. */
  line?: number;
  /** Missing required Hevy header names when `code === "missing_columns"`. */
  missingColumns?: readonly string[];
}

export class HevyCsvFormatError extends Error {
  readonly code: HevyCsvErrorCode;
  readonly line?: number;
  readonly missingColumns?: readonly string[];

  constructor(init: HevyCsvFormatErrorInit) {
    super(init.message);
    this.name = "HevyCsvFormatError";
    this.code = init.code;
    if (init.line !== undefined) {
      this.line = init.line;
    }
    if (init.missingColumns !== undefined) {
      this.missingColumns = [...init.missingColumns];
    }
  }
}

export type ParseHevyCsvResult =
  | {
      ok: true;
      rows: HevyCsvRow[];
      hasImperialWeight: boolean;
      hasImperialDistance: boolean;
    }
  | {
      ok: false;
      error: HevyCsvFormatError;
    };

interface TokenizedRecord {
  fields: string[];
  line: number;
}

type TokenizeResult =
  | { ok: true; records: TokenizedRecord[] }
  | { ok: false; error: HevyCsvFormatError };

const STATE = {
  StartOfField: 0,
  InUnquoted: 1,
  InQuoted: 2,
  AfterClosingQuote: 3,
} as const;
type TokenizerState = (typeof STATE)[keyof typeof STATE];

/**
 * Strict RFC-4180 CSV tokenizer.
 *
 * - Strips a single leading UTF-8 BOM (`\uFEFF`) if present.
 * - Accepts `\r\n`, `\n`, and `\r` as record delimiters outside quotes.
 * - Preserves every cell's exact raw untrimmed characters (including embedded
 *   newlines and surrounding spaces) because deterministic Hevy IDs hash the
 *   raw cell strings.
 */
function tokenizeCsv(input: string): TokenizeResult {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const len = text.length;
  if (len === 0) {
    return {
      ok: false,
      error: new HevyCsvFormatError({
        code: "empty",
        message: "The CSV file is empty.",
      }),
    };
  }

  const records: TokenizedRecord[] = [];
  let fields: string[] = [];
  let state: TokenizerState = STATE.StartOfField;
  let line = 1;
  let recordStartLine = 1;
  let fieldStartLine = 1;
  let segmentStart = 0;
  let chunks: string[] | null = null;

  const finishField = (endIndex: number): void => {
    const tail = text.slice(segmentStart, endIndex);
    if (chunks === null) {
      fields.push(tail);
    } else {
      chunks.push(tail);
      fields.push(chunks.join(""));
      chunks = null;
    }
  };

  const finishRecord = (): void => {
    records.push({ fields, line: recordStartLine });
    fields = [];
    recordStartLine = line;
  };

  for (let i = 0; i < len; i += 1) {
    const ch = text.charCodeAt(i);

    if (state === STATE.StartOfField) {
      if (fields.length === 0) {
        recordStartLine = line;
      }
      if (ch === 0x22 /* " */) {
        state = STATE.InQuoted;
        fieldStartLine = line;
        segmentStart = i + 1;
        chunks = null;
      } else if (ch === 0x2c /* , */) {
        fields.push("");
      } else if (ch === 0x0d /* \r */ || ch === 0x0a /* \n */) {
        if (ch === 0x0d && i + 1 < len && text.charCodeAt(i + 1) === 0x0a) {
          i += 1;
        }
        fields.push("");
        line += 1;
        finishRecord();
      } else {
        state = STATE.InUnquoted;
        fieldStartLine = line;
        segmentStart = i;
        chunks = null;
      }
      continue;
    }

    if (state === STATE.InUnquoted) {
      if (ch === 0x2c /* , */) {
        finishField(i);
        state = STATE.StartOfField;
      } else if (ch === 0x0d /* \r */ || ch === 0x0a /* \n */) {
        finishField(i);
        if (ch === 0x0d && i + 1 < len && text.charCodeAt(i + 1) === 0x0a) {
          i += 1;
        }
        line += 1;
        finishRecord();
        state = STATE.StartOfField;
      } else if (ch === 0x22 /* " */) {
        return {
          ok: false,
          error: new HevyCsvFormatError({
            code: "invalid_quote",
            line,
            message: `Unexpected quote inside an unquoted field on line ${line}.`,
          }),
        };
      }
      continue;
    }

    if (state === STATE.InQuoted) {
      if (ch === 0x22 /* " */) {
        if (i + 1 < len && text.charCodeAt(i + 1) === 0x22 /* "" */) {
          if (chunks === null) chunks = [];
          chunks.push(text.slice(segmentStart, i + 1));
          i += 1;
          segmentStart = i + 1;
        } else {
          finishField(i);
          state = STATE.AfterClosingQuote;
        }
      } else if (ch === 0x0d /* \r */) {
        if (i + 1 < len && text.charCodeAt(i + 1) === 0x0a) {
          i += 1;
        }
        line += 1;
      } else if (ch === 0x0a /* \n */) {
        line += 1;
      }
      continue;
    }

    // STATE.AfterClosingQuote
    if (ch === 0x2c /* , */) {
      state = STATE.StartOfField;
    } else if (ch === 0x0d /* \r */ || ch === 0x0a /* \n */) {
      if (ch === 0x0d && i + 1 < len && text.charCodeAt(i + 1) === 0x0a) {
        i += 1;
      }
      line += 1;
      finishRecord();
      state = STATE.StartOfField;
    } else {
      return {
        ok: false,
        error: new HevyCsvFormatError({
          code: "invalid_quote",
          line,
          message: `Unexpected character after closing quote on line ${line}.`,
        }),
      };
    }
  }

  if (state === STATE.InQuoted) {
    return {
      ok: false,
      error: new HevyCsvFormatError({
        code: "unterminated_quote",
        line: fieldStartLine,
        message: `Unterminated quoted field starting on line ${fieldStartLine}.`,
      }),
    };
  }

  if (state === STATE.InUnquoted) {
    finishField(len);
    finishRecord();
  } else if (state === STATE.AfterClosingQuote) {
    finishRecord();
  } else if (fields.length > 0) {
    // Trailing comma on the final line produces a trailing empty cell.
    fields.push("");
    finishRecord();
  }

  return { ok: true, records };
}

/**
 * Parses a Hevy CSV export string into raw, untrimmed {@link HevyCsvRow}
 * records suitable for `prepareHevyImport` / `groupHevyRows`.
 *
 * Cell values are NEVER trimmed or normalized so deterministic UUIDv5 IDs hash
 * the exact raw strings from the file.
 */
export function parseHevyCsv(csvText: string): ParseHevyCsvResult {
  const tokenized = tokenizeCsv(csvText);
  if (!tokenized.ok) return tokenized;

  const { records } = tokenized;
  const isBlankRecord = (record: TokenizedRecord): boolean =>
    record.fields.length === 1 && (record.fields[0]?.trim() ?? "") === "";

  const headerIndexInRecords = records.findIndex(
    (record) => !isBlankRecord(record),
  );
  if (headerIndexInRecords === -1) {
    return {
      ok: false,
      error: new HevyCsvFormatError({
        code: "empty",
        message: "The CSV file is empty.",
      }),
    };
  }
  const headerRecord = records[headerIndexInRecords] as TokenizedRecord;

  const headerIndex = new Map<string, number>();
  for (let i = 0; i < headerRecord.fields.length; i += 1) {
    const normalized = (headerRecord.fields[i] as string).trim().toLowerCase();
    if (normalized === "") continue;
    if (headerIndex.has(normalized)) {
      return {
        ok: false,
        error: new HevyCsvFormatError({
          code: "duplicate_header",
          line: headerRecord.line,
          message: `Duplicate CSV header column "${normalized}".`,
        }),
      };
    }
    headerIndex.set(normalized, i);
  }

  const missingColumns: string[] = [];
  for (const col of REQUIRED_HEVY_BASE_COLUMNS) {
    if (!headerIndex.has(col)) missingColumns.push(col);
  }
  const weightKgIdx = headerIndex.get("weight_kg");
  const weightLbsIdx = headerIndex.get("weight_lbs");
  if (weightKgIdx === undefined && weightLbsIdx === undefined) {
    missingColumns.push("weight_kg");
  }
  const distanceKmIdx = headerIndex.get("distance_km");
  const distanceMilesIdx = headerIndex.get("distance_miles");
  if (distanceKmIdx === undefined && distanceMilesIdx === undefined) {
    missingColumns.push("distance_km");
  }

  if (missingColumns.length > 0) {
    return {
      ok: false,
      error: new HevyCsvFormatError({
        code: "missing_columns",
        line: headerRecord.line,
        missingColumns,
        message: `Not a valid Hevy CSV export: missing required column${missingColumns.length === 1 ? "" : "s"} ${missingColumns.join(", ")}.`,
      }),
    };
  }

  const titleIdx = headerIndex.get("title") as number;
  const startTimeIdx = headerIndex.get("start_time") as number;
  const endTimeIdx = headerIndex.get("end_time") as number;
  const descriptionIdx = headerIndex.get("description") as number;
  const exerciseTitleIdx = headerIndex.get("exercise_title") as number;
  const supersetIdIdx = headerIndex.get("superset_id") as number;
  const exerciseNotesIdx = headerIndex.get("exercise_notes") as number;
  const setIndexIdx = headerIndex.get("set_index") as number;
  const setTypeIdx = headerIndex.get("set_type") as number;
  const repsIdx = headerIndex.get("reps") as number;
  const durationSecondsIdx = headerIndex.get("duration_seconds") as number;
  const rpeIdx = headerIndex.get("rpe") as number;

  const expectedWidth = headerRecord.fields.length;
  const rows: HevyCsvRow[] = [];

  for (let r = headerIndexInRecords + 1; r < records.length; r += 1) {
    const record = records[r] as TokenizedRecord;
    // Ignore completely empty lines (e.g. trailing blank lines added by
    // spreadsheet tools or editors) without altering any non-empty cell.
    if (isBlankRecord(record)) continue;
    if (record.fields.length !== expectedWidth) {
      return {
        ok: false,
        error: new HevyCsvFormatError({
          code: "column_count_mismatch",
          line: record.line,
          message: `CSV row on line ${record.line} has ${record.fields.length} column${record.fields.length === 1 ? "" : "s"}, expected ${expectedWidth}.`,
        }),
      };
    }

    const cells = record.fields;
    const row: HevyCsvRow = {
      title: cells[titleIdx] as string,
      start_time: cells[startTimeIdx] as string,
      end_time: cells[endTimeIdx] as string,
      description: cells[descriptionIdx] as string,
      exercise_title: cells[exerciseTitleIdx] as string,
      superset_id: cells[supersetIdIdx] as string,
      exercise_notes: cells[exerciseNotesIdx] as string,
      set_index: cells[setIndexIdx] as string,
      set_type: cells[setTypeIdx] as string,
      weight_kg:
        weightKgIdx !== undefined ? (cells[weightKgIdx] as string) : "",
      ...(weightLbsIdx !== undefined
        ? { weight_lbs: cells[weightLbsIdx] as string }
        : {}),
      reps: cells[repsIdx] as string,
      distance_km:
        distanceKmIdx !== undefined ? (cells[distanceKmIdx] as string) : "",
      ...(distanceMilesIdx !== undefined
        ? { distance_miles: cells[distanceMilesIdx] as string }
        : {}),
      duration_seconds: cells[durationSecondsIdx] as string,
      rpe: cells[rpeIdx] as string,
    };
    rows.push(row);
  }

  return {
    ok: true,
    rows,
    hasImperialWeight: weightLbsIdx !== undefined,
    hasImperialDistance: distanceMilesIdx !== undefined,
  };
}
