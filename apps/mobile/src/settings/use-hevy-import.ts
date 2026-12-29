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
        console.warn("Couldn't check the Hevy file", e);
        setStep({
          kind: "failed",
          file,
          message: "lite couldn't check this file. Nothing new was imported.",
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
        // Really added, so these exercises' own pages don't ask again. First, so it holds when
        // the import stops partway. Help leaves nothing to ask about but older sets.
        if (addedWasHelp === false)
          await Promise.all(
            helpToAsk(prepared.maybeHelp, includeAfterFirstLiteWorkout).map(
              (e) => closeOldHelp(app.ownerId, e.exerciseId).catch(() => {}),
            ),
          );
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
        if (mounted.current) setStep({ kind: "done", result });
      } catch (e) {
        app.sync.trigger("local_write");
        if (!mounted.current) return;
        if (e instanceof HevyImportNotReadyError)
          return setStep({ kind: "not_ready", file });
        console.warn("The Hevy import stopped", e);
        setStep({
          kind: "failed",
          file,
          message:
            "Any workouts imported so far are saved. Try again to add the rest.",
        });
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
