import {
  type HevyImportCounts,
  type HevyImportProgress,
  type HevyImportResult,
  MUSCLES,
  readSyncDiagnostics,
} from "@lite/core";
import { usePreventRemove, useRouter } from "expo-router";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useCrew } from "@/crew/crew-store";
import { COLD } from "@/crew/heat";
import { Place } from "@/crew/place";
import { useAppStore } from "@/data/app-store";
import { Count } from "@/settings/components";
import { notify } from "@/settings/confirm";
import { useMounted } from "@/settings/hooks";
import {
  importCount,
  phaseLabel,
  plural,
  progressFraction,
} from "@/settings/logic";
import { canPasteCsv, pickCsv } from "@/settings/pick-csv";
import { seedSettingsPreview } from "@/settings/preview";
import { type ImportStep, useHevyImport } from "@/settings/use-hevy-import";
import type { CameraSpec, FigureSpec } from "@/stage/engine";
import type { MoveName } from "@/stage/moves";
import { stage } from "@/stage/stage";
import { Haptic } from "@/ui/haptic";
import { Act, Bar, Field, T, useRoom, Wrong } from "@/ui/kit";

const CAMERA: CameraSpec = {
  at: [0, 0.95, 0],
  height: 2.25,
  width: 1.6,
  pitch: 0.1,
};

/** Every muscle warms in turn as the file goes in, so you can watch years come back. */
function filled(fraction: number) {
  return COLD.map((_, i) =>
    i < MUSCLES.length
      ? Math.max(0, Math.min(1, fraction * MUSCLES.length - i)) * 0.85
      : 0,
  );
}

const POSE: Record<ImportStep["kind"], MoveName> = {
  pick: "offer",
  reading: "idle",
  not_ready: "idle",
  format_error: "idle",
  failed: "idle",
  preview: "idle",
  running: "idle",
  done: "idle",
};

/**
 * Imports a Hevy CSV export (docs/sync/import.md): pick a file, check the
 * counts, write the workouts with progress, then a summary.
 */
export default function ImportHevyScreen() {
  const app = useAppStore();
  const { me, heatOf } = useCrew();
  const { step, setStep, preview, run, reset } = useHevyImport();
  const running = step.kind === "running";

  // The importer checks firstSyncDone itself; this only says so before a file is picked.
  useEffect(() => {
    let live = true;
    void seedSettingsPreview(app)
      .then(() =>
        app.store.read((db) =>
          readSyncDiagnostics(db, { ownerId: app.ownerId, errorLimit: 0 }),
        ),
      )
      .then(
        (d) => {
          if (live && !d.firstSyncDone)
            setStep((s) =>
              s.kind === "pick" ? { kind: "not_ready", file: null } : s,
            );
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [app, setStep]);

  // Leaving mid-import would hide the progress; the rows already written stay either way.
  usePreventRemove(running, () =>
    notify(
      "Still importing",
      "Stay here until it finishes. Workouts written so far are saved.",
    ),
  );

  const kind = step.kind;
  useEffect(() => {
    if (kind === "done") {
      Haptic.success();
      stage.play(me.id, "cheer", 1.4);
    } else if (kind === "failed" || kind === "format_error") Haptic.refuse();
  }, [kind, me.id]);

  const fraction =
    step.kind === "running"
      ? progressFraction(step.progress)
      : step.kind === "done"
        ? 1
        : null;
  const own = heatOf(me.id);
  const figures = useMemo<FigureSpec[]>(
    () => [
      {
        id: me.id,
        person: me,
        at: [0, 0],
        move: POSE[kind],
        // The body fills as rows land, then shows what is really warm again.
        heat: fraction === null || kind === "done" ? own : filled(fraction),
        ring:
          fraction === null || kind === "done"
            ? null
            : { progress: fraction, tone: "heat" },
      },
    ],
    [me, own, kind, fraction],
  );
  return (
    <Place
      person={me}
      figures={figures}
      camera={CAMERA}
      open={kind === "preview" || kind === "done" ? 0.38 : 0.52}
      back={!running}
    >
      <StepView step={step} preview={preview} run={run} reset={reset} />
    </Place>
  );
}

function StepView({
  step,
  preview,
  run,
  reset,
}: {
  step: ImportStep;
  preview: (file: { name: string; text: string }) => Promise<void>;
  run: (include: boolean) => Promise<void>;
  reset: () => void;
}) {
  switch (step.kind) {
    case "pick":
      return <PickStep onFile={preview} />;
    case "reading":
      return <Reading name={step.name} />;
    case "not_ready":
      return (
        <NotReady
          onReady={() => (step.file ? void preview(step.file) : reset())}
        />
      );
    case "format_error":
      return (
        <Failed
          title={step.title}
          body={step.body}
          name={step.name}
          action="Another file"
          onRetry={reset}
        />
      );
    case "failed":
      return (
        <Failed
          title="Import didn't finish"
          body={step.message}
          name={step.file.name}
          action="Try again"
          onRetry={() => void preview(step.file)}
        />
      );
    case "preview":
      return (
        <PreviewStep
          name={step.file.name}
          counts={step.counts}
          onImport={(include) => void run(include)}
          onPickAnother={reset}
        />
      );
    case "running":
      return <Running progress={step.progress} />;
    case "done":
      return <Done result={step.result} />;
  }
}

const Head = ({
  children,
  alert = false,
}: {
  children: ReactNode;
  alert?: boolean;
}) => (
  <T as="big" accessibilityRole={alert ? "alert" : "header"}>
    {children}
  </T>
);

function PickStep({
  onFile,
}: {
  onFile: (file: { name: string; text: string }) => Promise<void>;
}) {
  const mounted = useMounted();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");

  const choose = async () => {
    if (picking) return;
    setPicking(true);
    setError(null);
    const r = await pickCsv();
    if (!mounted.current) return;
    setPicking(false);
    if (r.kind === "error") return setError(r.message);
    if (r.kind === "picked") void onFile({ name: r.name, text: r.text });
  };

  return (
    <>
      <Head>Bring your Hevy history</Head>
      <T tone="soft">
        In Hevy, go to Settings, then Export & import data, then Export
        workouts. Open that file here.
      </T>
      <Bar
        tall
        icon="file"
        label="Choose file"
        spoken="Choose CSV file"
        busy={picking}
        onPress={() => void choose()}
      />
      {error && <Wrong>{error}</Wrong>}
      {canPasteCsv &&
        (pasting ? (
          <>
            <Field
              label="CSV text"
              value={pasted}
              onChangeText={setPasted}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="title,start_time,end_time"
              style={styles.paste}
            />
            <Bar
              tone="pad"
              icon="next"
              label="Read it"
              disabled={!pasted.trim()}
              onPress={() => void onFile({ name: "Pasted CSV", text: pasted })}
            />
          </>
        ) : (
          <Bar
            tone="pad"
            icon="edit"
            label="Paste CSV"
            onPress={() => setPasting(true)}
          />
        ))}
    </>
  );
}

function Reading({ name }: { name: string }) {
  const room = useRoom();
  return (
    <View
      style={styles.reading}
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={`Reading ${name}`}
    >
      <ActivityIndicator color={room.ink} size="large" />
      <T tone="soft">{name}</T>
    </View>
  );
}

function NotReady({ onReady }: { onReady: () => void }) {
  const app = useAppStore();
  const mounted = useMounted();
  const [syncing, setSyncing] = useState(false);
  const [stillWaiting, setStillWaiting] = useState(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const firstSyncDone = useCallback(
    () =>
      app.store
        .read((db) =>
          readSyncDiagnostics(db, { ownerId: app.ownerId, errorLimit: 0 }),
        )
        .then(
          (d) => d.firstSyncDone,
          () => false,
        ),
    [app],
  );

  // The first sync may finish on its own while this shows, or just before.
  useEffect(() => {
    const check = () =>
      void firstSyncDone().then((done) => {
        if (done && mounted.current) onReadyRef.current();
      });
    check();
    return app.sync.engine.subscribe((e) => {
      if (e.type === "cycle_succeeded") check();
    });
  }, [app, firstSyncDone, mounted]);

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    await app.sync.engine.requestCycle("manual_refresh").catch(() => {});
    const done = await firstSyncDone();
    if (!mounted.current) return;
    setSyncing(false);
    if (done) return onReadyRef.current();
    Haptic.refuse();
    setStillWaiting(true);
  };

  return (
    <>
      <Head>Sync first</Head>
      <T tone="soft">
        Your first sync has to finish, or workouts already on the server would
        come in twice.
      </T>
      {stillWaiting && (
        <Wrong>
          Still waiting on the server. Check your connection and try again.
        </Wrong>
      )}
      <Bar
        tall
        icon="sync"
        label="Sync now"
        busy={syncing}
        onPress={() => void syncNow()}
      />
    </>
  );
}

function Failed({
  title,
  body,
  name,
  action,
  onRetry,
}: {
  title: string;
  body: string;
  name: string;
  action: string;
  onRetry: () => void;
}) {
  return (
    <>
      <Head alert>{title}</Head>
      <T>{body}</T>
      <T as="small" tone="soft">
        {name}
      </T>
      <Bar tall icon="file" label={action} onPress={onRetry} />
    </>
  );
}

function PreviewStep({
  name,
  counts,
  onImport,
  onPickAnother,
}: {
  name: string;
  counts: HevyImportCounts;
  onImport: (include: boolean) => void;
  onPickAnother: () => void;
}) {
  const [include, setInclude] = useState(false);
  const n = importCount(counts, include);
  // The PR pass runs at the end of every import, even an empty one, so a run
  // that died before it finishes here (docs/sync/import.md).
  const recheck = n === 0 && counts.alreadyImported > 0;
  const since = counts.firstLiteWorkoutStartedAt
    ? new Date(counts.firstLiteWorkoutStartedAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;
  return (
    <>
      <Count
        loud
        n={n}
        label={n === 1 ? "workout to import" : "workouts to import"}
        hint={`${counts.workoutsInFile.toLocaleString("en-US")} in ${name}`}
      />
      {counts.alreadyImported > 0 && (
        <Count n={counts.alreadyImported} label="already here" />
      )}
      {counts.deletedBefore > 0 && (
        <Count n={counts.deletedBefore} label="skipped, you deleted them" />
      )}
      {counts.unreadable > 0 && (
        <Count n={counts.unreadable} label="unreadable start time" />
      )}
      {counts.afterFirstLiteWorkout > 0 && (
        <Act
          icon="plus"
          label={`Also ${counts.afterFirstLiteWorkout.toLocaleString("en-US")} since ${since ?? "you started lite"}`}
          spoken={`Also import ${plural(counts.afterFirstLiteWorkout, "workout")} from after you started using lite`}
          hint="Probably logged in both apps"
          right={include ? undefined : "Maybe in both apps"}
          selected={include}
          onPress={() => setInclude((v) => !v)}
        />
      )}
      {recheck && (
        <T tone="soft">
          Nothing new. If an earlier import stopped partway, this finishes its
          PRs.
        </T>
      )}
      <Bar
        tall
        icon={recheck ? "sync" : "file"}
        tone={n > 0 ? "heat" : "solid"}
        label={
          n > 0
            ? `Import ${n.toLocaleString("en-US")}`
            : recheck
              ? "Recheck PRs"
              : "Nothing new"
        }
        spoken={
          n > 0
            ? `Import ${plural(n, "workout")}`
            : recheck
              ? "Recheck PRs"
              : "Nothing new to import"
        }
        haptic="confirm"
        disabled={n === 0 && !recheck}
        onPress={() => onImport(include)}
      />
      <Bar tone="pad" label="Another file" onPress={onPickAnother} />
    </>
  );
}

function Running({ progress }: { progress: HevyImportProgress }) {
  const percent = Math.round(progressFraction(progress) * 100);
  const label = phaseLabel(progress.phase);
  return (
    <>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: percent }}
      >
        <T as="huge">{progress.workoutsDone.toLocaleString("en-US")}</T>
        <T tone="soft">
          of {plural(progress.workoutsTotal, "workout")},{" "}
          {plural(progress.setsImported, "set")}
        </T>
      </View>
      <T as="num" accessibilityLiveRegion="polite">
        {label}
      </T>
      <T tone="soft">
        Stay here until it finishes. If lite closes, import the file again to
        pick up the rest.
      </T>
    </>
  );
}

function Done({ result }: { result: HevyImportResult }) {
  const router = useRouter();
  const skipped = [
    { label: "already here", n: result.skippedAlreadyImported },
    { label: "deleted before", n: result.skippedDeletedBefore },
    { label: "after you started lite", n: result.skippedAfterFirstLiteWorkout },
    { label: "unreadable", n: result.skippedUnreadable },
  ].filter((s) => s.n > 0);
  const made = [
    {
      label:
        result.customExercisesCreated === 1
          ? "new exercise of your own"
          : "new exercises of your own",
      n: result.customExercisesCreated,
    },
    { label: "of your exercises reused", n: result.customExercisesReused },
    { label: "PRs updated", n: result.prPatches },
  ].filter((s) => s.n > 0);
  return (
    <>
      <Count
        loud
        n={result.workoutsImported}
        label={
          result.workoutsImported === 1
            ? "workout imported"
            : "workouts imported"
        }
      />
      {result.workoutsImported > 0 && (
        <>
          <Count n={result.entriesImported} label="exercises" />
          <Count n={result.setsImported} label="sets" />
        </>
      )}
      {made.map((s) => (
        <Count key={s.label} {...s} />
      ))}
      {skipped.length > 0 && (
        <T as="title" accessibilityRole="header">
          Skipped
        </T>
      )}
      {skipped.map((s) => (
        <Count key={s.label} {...s} />
      ))}
      <Bar
        tall
        icon="check"
        label="Done"
        onPress={() => router.dismissTo("/")}
      />
    </>
  );
}

const styles = StyleSheet.create({
  paste: {
    minHeight: 120,
    maxHeight: 240,
    fontSize: 13,
    textAlignVertical: "top",
  },
  reading: { alignItems: "center", gap: 16, paddingVertical: 32 },
});
