import {
  HevyCsvFormatError,
  type HevyImportCounts,
  HevyImportNotReadyError,
  type HevyImportProgress,
  type HevyImportResult,
  type PreparedHevyImport,
  previewHevyCsvImport,
} from "@lite/core";
import { useCallback, useRef, useState } from "react";
import { useAppStore } from "@/data/app-store";
import { closeOldHelp } from "@/exercises/old-help-offer";
import { useMounted } from "./hooks";
import { csvErrorMessage, deviceTimeZone, helpToAsk } from "./logic";

export interface CsvFile {
  name: string;
  text: string;
}

export type ImportStep =
  | { kind: "pick" }
  | { kind: "reading"; name: string }
  | { kind: "not_ready"; file: CsvFile | null }
  | { kind: "format_error"; name: string; title: string; body: string }
  | {
      kind: "preview";
      file: CsvFile;
      counts: HevyImportCounts;
      prepared: PreparedHevyImport;
    }
  | { kind: "running"; progress: HevyImportProgress }
  | { kind: "done"; result: HevyImportResult }
  | { kind: "failed"; file: CsvFile; message: string };

// Lets the spinner paint before a big file parses on the JS thread.
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 16));

/**
 * The Hevy import's steps: pick, preview counts, run with progress, summary.
 * A second start while one runs is dropped.
 */
export function useHevyImport() {
  const app = useAppStore();
  const mounted = useMounted();
  const [step, setStep] = useState<ImportStep>({ kind: "pick" });
  // A ref, not state: two taps in one frame both see the old state.
  const busy = useRef(false);

  const preview = useCallback(
    async (file: CsvFile) => {
      if (busy.current) return;
      busy.current = true;
      setStep({ kind: "reading", name: file.name });
      try {
        await nextFrame();
        const r = await previewHevyCsvImport(file.text, {
          db: app.db,
          store: app.store,
          userId: app.ownerId,
          timeZone: deviceTimeZone(),
          generateId: app.newId,
        });
        if (!mounted.current) return;
        if (!r.ok)
          return setStep({
            kind: "format_error",
            name: file.name,
            ...csvErrorMessage(r.error),
          });
        setStep({
          kind: "preview",
          file,
          counts: r.counts,
          prepared: r.prepared,
        });
      } catch (e) {
        if (!mounted.current) return;
        if (e instanceof HevyImportNotReadyError)
          return setStep({ kind: "not_ready", file });
        if (e instanceof HevyCsvFormatError)
          return setStep({
            kind: "format_error",
            name: file.name,
            ...csvErrorMessage(e),
          });
        setStep({
          kind: "failed",
          file,
          message: `Couldn't read the file: ${String(e)}`,
        });
      } finally {
        busy.current = false;
      }
    },
    [app, mounted],
  );

  const run = useCallback(
    async (
      includeAfterFirstLiteWorkout: boolean,
      addedWasHelp: boolean | null,
    ) => {
      if (busy.current || step.kind !== "preview") return;
      busy.current = true;
      const { prepared, file } = step;
      const total = includeAfterFirstLiteWorkout
        ? step.counts.toImportIncludingAfterFirstLiteWorkout
        : step.counts.toImport;
      setStep({
        kind: "running",
        progress: {
          phase: "writing",
          workoutsTotal: total,
          workoutsDone: 0,
          workoutsImported: 0,
          setsImported: 0,
        },
      });
      try {
        const result = await prepared.run({
          includeAfterFirstLiteWorkout,
          addedWasHelp: addedWasHelp ?? false,
          onProgress: (progress) => {
            if (mounted.current) setStep({ kind: "running", progress });
          },
          // Each chunk is ordinary local rows and ops, so they can push while the rest writes.
          onChunkCommitted: () => app.sync.trigger("local_write"),
        });
        app.sync.trigger("local_write");
        // It really was added, so their own pages don't ask again. After help, only sets this
        // import didn't write can still say added weight, and nobody has asked about those.
        if (addedWasHelp === false)
          await Promise.all(
            helpToAsk(prepared.maybeHelp, includeAfterFirstLiteWorkout).map(
              (e) => closeOldHelp(app.ownerId, e.exerciseId).catch(() => {}),
            ),
          );
        if (mounted.current) setStep({ kind: "done", result });
      } catch (e) {
        app.sync.trigger("local_write");
        if (!mounted.current) return;
        setStep(
          e instanceof HevyImportNotReadyError
            ? { kind: "not_ready", file }
            : {
                kind: "failed",
                file,
                message: `The import stopped: ${String(e)}. Workouts written so far are saved; running it again picks up the rest.`,
              },
        );
      } finally {
        busy.current = false;
      }
    },
    [app, mounted, step],
  );

  const reset = useCallback(() => {
    if (!busy.current) setStep({ kind: "pick" });
  }, []);

  return { step, setStep, preview, run, reset };
}
