import {
  type HevyImportCounts,
  type HevyImportProgress,
  type HevyImportResult,
  readSyncDiagnostics,
} from "@lite/core";
import { usePreventRemove, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useAppStore } from "@/data/app-store";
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
import { Field } from "@/space/field";
import { Key } from "@/space/key";
import { GROUPS, HUES } from "@/space/muscles";
import { Blank, Fault, Page } from "@/space/page";
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

/**
 * Imports a Hevy CSV export (docs/sync/import.md): pick a file, check the
 * counts, write the workouts with progress, then a summary.
 */
export default function ImportHevyScreen() {
  const app = useAppStore();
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
    notify("Import in progress", "Almost there. Stay here until it finishes."),
  );

  return (
    <Page title="Hevy">
      <StepView step={step} preview={preview} run={run} reset={reset} />
    </Page>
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
        <ErrorStep
          title={step.title}
          body={step.body}
          name={step.name}
          onRetry={reset}
        />
      );
    case "failed":
      return (
        <ErrorStep
          title="Stopped partway"
          body={step.message}
          name={step.file.name}
          onRetry={() => void preview(step.file)}
          retryLabel="Try again"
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

function PickStep({
  onFile,
}: {
  onFile: (file: { name: string; text: string }) => Promise<void>;
}) {
  const styles = useStyles();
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
      <Text style={styles.path}>
        In Hevy: Profile › Settings › Export & import data › Export workouts
      </Text>
      <View style={styles.row}>
        <Key
          wide
          size={110}
          glyph="file"
          label="CSV"
          tone="ink"
          busy={picking}
          onPress={() => void choose()}
          a11y="Choose CSV file"
        />
      </View>
      {error && <Fault text={error} />}
      {canPasteCsv &&
        (pasting ? (
          <>
            <Field
              label="CSV text"
              value={pasted}
              onChangeText={setPasted}
              multiline
              size={16}
              autoCapitalize="none"
            />
            <Key
              glyph="check"
              disabled={!pasted.trim()}
              onPress={() => void onFile({ name: "Pasted CSV", text: pasted })}
              a11y="Preview import"
            />
          </>
        ) : (
          <Key
            glyph="copy"
            label="Paste"
            a11y="Paste CSV instead"
            onPress={() => setPasting(true)}
          />
        ))}
    </>
  );
}

function Reading({ name }: { name: string }) {
  return <Blank busy text={`Reading ${name}`} />;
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
    setStillWaiting(true);
  };

  return (
    <Blank glyph="sync" text="Sync once first, so nothing is imported twice">
      <Key
        glyph="sync"
        tone="ink"
        size={64}
        style={{ width: 128 }}
        busy={syncing}
        onPress={() => void syncNow()}
        a11y="Sync now"
      />
      {stillWaiting && <Fault text="Can't reach the server" />}
    </Blank>
  );
}

function ErrorStep({
  title,
  body,
  name,
  onRetry,
  retryLabel = "Choose another file",
}: {
  title: string;
  body: string;
  name: string;
  onRetry: () => void;
  retryLabel?: string;
}) {
  return (
    <Blank glyph="file" alert text={title}>
      <Fault text={`${name}: ${body}`} />
      <Key
        glyph="sync"
        tone="ink"
        size={64}
        style={{ width: 128 }}
        onPress={onRetry}
        a11y={retryLabel}
      />
    </Blank>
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
  const styles = useStyles();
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

  const skipped = [
    ["already here", counts.alreadyImported],
    ["deleted before", counts.deletedBefore],
    ["unreadable", counts.unreadable],
  ] as const;
  return (
    <>
      <Text style={styles.huge} accessibilityLabel={`${n} to import`}>
        {n.toLocaleString("en-US")}
      </Text>
      <Text style={styles.path}>
        {["of", counts.workoutsInFile.toLocaleString("en-US"), "in", name].join(
          " ",
        )}
      </Text>
      {skipped
        .filter(([, v]) => v > 0)
        .map(([label, v]) => (
          <Text key={label} style={styles.path}>
            {[v.toLocaleString("en-US"), label].join(" ")}
          </Text>
        ))}
      {counts.afterFirstLiteWorkout > 0 && (
        <View style={styles.row}>
          <Key
            glyph={include ? "check" : "plus"}
            selected={include}
            onPress={() => setInclude((v) => !v)}
            a11y={`Also import ${plural(counts.afterFirstLiteWorkout, "workout")} from after you started using lite`}
          />
          <Text style={[styles.path, styles.grow]}>
            {[
              counts.afterFirstLiteWorkout,
              since ? `since ${since},` : "since you started lite,",
              "maybe logged in both",
            ].join(" ")}
          </Text>
        </View>
      )}
      {recheck && (
        <Text style={styles.path}>
          Nothing new. Finishes an import that stopped partway.
        </Text>
      )}
      <View style={styles.row}>
        <Key
          glyph="file"
          size={72}
          onPress={onPickAnother}
          a11y="Choose another file"
        />
        <Key
          wide
          size={72}
          tone="ink"
          glyph={recheck ? "sync" : "import"}
          disabled={n === 0 && !recheck}
          onPress={() => onImport(include)}
          a11y={
            n > 0
              ? `Import ${plural(n, "workout")}`
              : recheck
                ? "Recheck PRs"
                : "Nothing new to import"
          }
        />
      </View>
    </>
  );
}

function Running({ progress }: { progress: HevyImportProgress }) {
  const styles = useStyles();
  const c = useColors();
  const label = phaseLabel(progress.phase);
  const slabs = 24;
  const filled = Math.round(progressFraction(progress) * slabs);
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{
        min: 0,
        max: 100,
        now: Math.round(progressFraction(progress) * 100),
      }}
    >
      <Text style={styles.huge}>
        {progress.workoutsDone.toLocaleString("en-US")}
      </Text>
      <Text style={styles.path}>
        {progress.phase === "recomputing"
          ? "Records"
          : `of ${progress.workoutsTotal.toLocaleString("en-US")}`}
      </Text>
      {/* Your history going up, a slab at a time. */}
      <View style={styles.tower}>
        {Array.from({ length: slabs }, (_, i) => {
          const hue = HUES[GROUPS[Math.floor(i / 3) % 6] ?? "other"];
          return (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed stack
              key={i}
              style={{
                height: 12,
                backgroundColor: i < filled ? hue.front : c.surface,
              }}
            />
          );
        })}
      </View>
    </View>
  );
}

function Done({ result }: { result: HevyImportResult }) {
  const styles = useStyles();
  const router = useRouter();
  const lines = [
    [result.setsImported, "sets"],
    [result.customExercisesCreated, "new exercises"],
    [result.customExercisesReused, "exercises matched"],
    [result.prPatches, "records updated"],
    [result.skippedAlreadyImported, "already here"],
    [result.skippedDeletedBefore, "deleted before"],
    [result.skippedAfterFirstLiteWorkout, "after you started lite, skipped"],
    [result.skippedUnreadable, "unreadable"],
  ] as const;
  useEffect(() => {
    Haptic.land();
  }, []);
  return (
    <>
      <Text style={styles.huge}>
        {result.workoutsImported.toLocaleString("en-US")}
      </Text>
      <Text style={styles.path}>
        {result.workoutsImported === 1 ? "workout" : "workouts"}
      </Text>
      {lines
        .filter(([v]) => v > 0)
        .map(([v, label]) => (
          <Text key={label} style={styles.path}>
            {[v.toLocaleString("en-US"), label].join(" ")}
          </Text>
        ))}
      <Key
        glyph="rank"
        tone="ink"
        size={72}
        onPress={() =>
          router.dismissTo({
            pathname: "/",
            params: { at: "year", n: Date.now() },
          })
        }
        a11y="See your history"
      />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  grow: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  path: { fontSize: 20, lineHeight: 25, color: c.muted, fontWeight: "600" },
  huge: {
    fontSize: 104,
    lineHeight: 104,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  tower: { flexDirection: "column-reverse", gap: 1, width: 150, marginTop: 16 },
}));
