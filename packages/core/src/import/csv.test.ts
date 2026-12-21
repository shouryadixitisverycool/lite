import { describe, expect, it } from "vitest";
import { HevyCsvFormatError, parseHevyCsv } from "./csv.ts";

const METRIC_HEADER =
  "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe";

const IMPERIAL_HEADER =
  "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_lbs,reps,distance_miles,duration_seconds,rpe";

describe("parseHevyCsv", () => {
  it("parses a standard metric Hevy CSV with UTF-8 BOM and CRLF line endings", () => {
    const csv = [
      `\uFEFF${METRIC_HEADER}`,
      `"Push Day","15 Jan 2024, 07:30","15 Jan 2024, 08:30","Felt strong, hit PR","Bench Press (Barbell)",0,"Pause on chest",0,normal,100,5,,,8.5`,
      `"Push Day","15 Jan 2024, 07:30","15 Jan 2024, 08:30","Felt strong, hit PR","Bench Press (Barbell)",0,"Pause on chest",1,warmup,60,10,,,`,
      "",
    ].join("\r\n");

    const result = parseHevyCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.hasImperialWeight).toBe(false);
    expect(result.hasImperialDistance).toBe(false);
    expect(result.rows).toEqual([
      {
        title: "Push Day",
        start_time: "15 Jan 2024, 07:30",
        end_time: "15 Jan 2024, 08:30",
        description: "Felt strong, hit PR",
        exercise_title: "Bench Press (Barbell)",
        superset_id: "0",
        exercise_notes: "Pause on chest",
        set_index: "0",
        set_type: "normal",
        weight_kg: "100",
        reps: "5",
        distance_km: "",
        duration_seconds: "",
        rpe: "8.5",
      },
      {
        title: "Push Day",
        start_time: "15 Jan 2024, 07:30",
        end_time: "15 Jan 2024, 08:30",
        description: "Felt strong, hit PR",
        exercise_title: "Bench Press (Barbell)",
        superset_id: "0",
        exercise_notes: "Pause on chest",
        set_index: "1",
        set_type: "warmup",
        weight_kg: "60",
        reps: "10",
        distance_km: "",
        duration_seconds: "",
        rpe: "",
      },
    ]);
    expect("weight_lbs" in (result.rows[0] as object)).toBe(false);
    expect("distance_miles" in (result.rows[0] as object)).toBe(false);
  });

  it("preserves exact raw untrimmed cell values, escaped quotes, commas, and embedded newlines", () => {
    const csv = [
      METRIC_HEADER,
      `  Push Day  , 2024-01-15 07:30:00 , 2024-01-15 08:30:00 ,"Line 1\n""Quoted"", line 2","  Bench Press (Barbell)  ", 1 ,"Note\r\nwith CRLF", 0 , normal , 100.5 , 5 , , , 9 `,
    ].join("\n");

    const result = parseHevyCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toEqual({
      title: "  Push Day  ",
      start_time: " 2024-01-15 07:30:00 ",
      end_time: " 2024-01-15 08:30:00 ",
      description: 'Line 1\n"Quoted", line 2',
      exercise_title: "  Bench Press (Barbell)  ",
      superset_id: " 1 ",
      exercise_notes: "Note\r\nwith CRLF",
      set_index: " 0 ",
      set_type: " normal ",
      weight_kg: " 100.5 ",
      reps: " 5 ",
      distance_km: " ",
      duration_seconds: " ",
      rpe: " 9 ",
    });
  });

  it("supports imperial-only columns (weight_lbs and distance_miles) and reordered/extra columns", () => {
    const header = `extra_col,${IMPERIAL_HEADER},another_extra`;
    const csv = [
      header,
      `ignored,Morning Run,2024-01-15 07:30:00,2024-01-15 08:00:00,,Running,,,0,normal,225,5,3.1,1500,8,extra`,
    ].join("\n");

    const result = parseHevyCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.hasImperialWeight).toBe(true);
    expect(result.hasImperialDistance).toBe(true);
    expect(result.rows).toEqual([
      {
        title: "Morning Run",
        start_time: "2024-01-15 07:30:00",
        end_time: "2024-01-15 08:00:00",
        description: "",
        exercise_title: "Running",
        superset_id: "",
        exercise_notes: "",
        set_index: "0",
        set_type: "normal",
        weight_kg: "",
        weight_lbs: "225",
        reps: "5",
        distance_km: "",
        distance_miles: "3.1",
        duration_seconds: "1500",
        rpe: "8",
      },
    ]);
  });

  it("returns empty rows array for a valid header-only Hevy CSV", () => {
    const result = parseHevyCsv(`${METRIC_HEADER}\n`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toEqual([]);
  });

  it("rejects empty and whitespace-only files", () => {
    for (const input of ["", "\uFEFF", "   ", "\r\n", "\r\n\r\n", "  \n  "]) {
      const result = parseHevyCsv(input);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error).toBeInstanceOf(HevyCsvFormatError);
      expect(result.error.code).toBe("empty");
    }
  });

  it("ignores trailing and intermediate blank lines without altering cell values", () => {
    const csv = [
      METRIC_HEADER,
      `Push,2024-01-15 07:30:00,2024-01-15 08:30:00,,Bench,,,0,normal,100,5,,,`,
      "",
      "   ",
      `Push,2024-01-15 07:30:00,2024-01-15 08:30:00,,Bench,,,1,normal,100,5,,,`,
      "",
      "",
    ].join("\r\n");
    const result = parseHevyCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.set_index).toBe("0");
    expect(result.rows[1]?.set_index).toBe("1");
  });

  it("rejects non-Hevy CSV files with missing required columns", () => {
    const result = parseHevyCsv(
      "date,exercise,weight,reps\n2024-01-01,Bench,100,5\n",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(HevyCsvFormatError);
    expect(result.error.code).toBe("missing_columns");
    expect(result.error.line).toBe(1);
    expect(result.error.missingColumns).toContain("title");
    expect(result.error.missingColumns).toContain("start_time");
    expect(result.error.missingColumns).toContain("exercise_title");
    expect(result.error.missingColumns).toContain("weight_kg");
    expect(result.error.missingColumns).toContain("distance_km");
  });

  it("rejects duplicate headers", () => {
    const result = parseHevyCsv(`${METRIC_HEADER},title\n`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("duplicate_header");
    expect(result.error.line).toBe(1);
  });

  it("rejects unterminated quoted fields with starting line number", () => {
    const csv = `${METRIC_HEADER}\n"Push\nDay,2024-01-15 07:30:00`;
    const result = parseHevyCsv(csv);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unterminated_quote");
    expect(result.error.line).toBe(2);
  });

  it("rejects unescaped quotes inside unquoted fields and stray characters after closing quotes", () => {
    const inUnquoted = parseHevyCsv(
      `${METRIC_HEADER}\nPush"Day,2024-01-15 07:30:00,2024-01-15 08:00:00,,Bench,,,0,normal,100,5,,,`,
    );
    expect(inUnquoted.ok).toBe(false);
    if (!inUnquoted.ok) {
      expect(inUnquoted.error.code).toBe("invalid_quote");
      expect(inUnquoted.error.line).toBe(2);
    }

    const afterQuote = parseHevyCsv(
      `${METRIC_HEADER}\n"Push"x,2024-01-15 07:30:00,2024-01-15 08:00:00,,Bench,,,0,normal,100,5,,,`,
    );
    expect(afterQuote.ok).toBe(false);
    if (!afterQuote.ok) {
      expect(afterQuote.error.code).toBe("invalid_quote");
      expect(afterQuote.error.line).toBe(2);
    }
  });

  it("rejects rows with fewer or more columns than the header", () => {
    const shortRow = parseHevyCsv(`${METRIC_HEADER}\nPush,2024-01-15\n`);
    expect(shortRow.ok).toBe(false);
    if (!shortRow.ok) {
      expect(shortRow.error.code).toBe("column_count_mismatch");
      expect(shortRow.error.line).toBe(2);
    }

    const longRow = parseHevyCsv(
      `${METRIC_HEADER}\nPush,2024-01-15,2024-01-15,,Bench,,,0,normal,100,5,,,,extra\n`,
    );
    expect(longRow.ok).toBe(false);
    if (!longRow.ok) {
      expect(longRow.error.code).toBe("column_count_mismatch");
      expect(longRow.error.line).toBe(2);
    }
  });

  it("handles trailing empty field at EOF without trailing newline", () => {
    const csv = `${METRIC_HEADER}\nPush,2024-01-15 07:30:00,2024-01-15 08:30:00,,Bench,,,0,normal,100,5,,,`;
    const result = parseHevyCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.rpe).toBe("");
  });
});
