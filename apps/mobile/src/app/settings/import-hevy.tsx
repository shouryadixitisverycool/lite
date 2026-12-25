import {
  formatWeight,
  type HevyImportCounts,
  type HevyImportProgress,
  type HevyImportResult,
  type HevyMaybeHelp,
  readSyncDiagnostics,
} from "@lite/core";
import { Stack, usePreventRemove, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, TextInput, View } from "react-native";
import { useAppStore } from "@/data/app-store";
import { OwnWeightPicker } from "@/exercises/own-weight";
import {
  Block,
  CountRow,
  Divider,
  Note,
  ProgressBar,
  Section,
  Toggle,
} from "@/settings/components";
import { notify } from "@/settings/confirm";
import { useMounted } from "@/settings/hooks";
import {
  helpToAsk,
  importCount,
  phaseLabel,
  plural,
  progressFraction,
} from "@/settings/logic";
import { canPasteCsv, pickCsv } from "@/settings/pick-csv";
import { seedSettingsPreview } from "@/settings/preview";
import { type ImportStep, useHevyImport } from "@/settings/use-hevy-import";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/icon";
import { Text, themedStyles, useColors } from "@/ui/theme";

/**
 * Imports a Hevy CSV export (docs/sync/import.md): pick a file, check the
 * counts, write the workouts with progress, then a summary.
 */
export default function ImportHevyScreen() {
  const styles = useStyles();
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
    notify(
      "Import in progress",
      "Stay on this screen until it finishes. Workouts written so far are saved.",
    ),
  );

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen
        options={{
          title: "Import from Hevy",
          headerBackVisible: !running,
          gestureEnabled: !running,
        }}
      />
      <StepView step={step} preview={preview} run={run} reset={reset} />
    </ScrollView>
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
  run: (include: boolean, addedWasHelp: boolean | null) => Promise<void>;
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
          title="Import didn't finish"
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
          maybeHelp={step.prepared.maybeHelp}
          onImport={(include, addedWasHelp) => void run(include, addedWasHelp)}
          onPickAnother={reset}
        />
      );
    case "running":
      return <Running progress={step.progress} />;
    case "done":
      return <Done result={step.result} />;
  }
}

function Intro() {
  const styles = useStyles();
  return (
    <View style={styles.intro}>
      <Text style={styles.h1} accessibilityRole="header">
        Bring your Hevy history
      </Text>
      <Text style={styles.body}>
        Your past workouts, sets and PRs come over as they were. Importing the
        same file twice doesn't create duplicates.
      </Text>
    </View>
  );
}

function PickStep({
  onFile,
}: {
  onFile: (file: { name: string; text: string }) => Promise<void>;
}) {
  const styles = useStyles();
  const c = useColors();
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
      <Intro />
      <Section title="Export from Hevy">
        <Block>
          {[
            "In Hevy, open Profile › Settings › Export & import data.",
            "Tap Export workouts and save the CSV file.",
            "Come back here and choose that file.",
          ].map((line, i) => (
            <View key={line} style={styles.stepRow}>
              <View style={styles.stepNum}>
                <Text style={styles.stepNumText}>{i + 1}</Text>
              </View>
              <Text style={styles.stepText}>{line}</Text>
            </View>
          ))}
        </Block>
      </Section>
      <Button
        label="Choose CSV file"
        kind="primary"
        busy={picking}
        onPress={() => void choose()}
      />
      {error && (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      )}
      {canPasteCsv &&
        (pasting ? (
          <Section title="Paste CSV">
            <Block>
              <TextInput
                value={pasted}
                onChangeText={setPasted}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="title,start_time,end_time,…"
                placeholderTextColor={c.muted}
                accessibilityLabel="CSV text"
                style={styles.paste}
              />
              <View style={styles.actions}>
                <Button
                  label="Preview import"
                  kind="secondary"
                  disabled={!pasted.trim()}
                  onPress={() =>
                    void onFile({ name: "Pasted CSV", text: pasted })
                  }
                />
                <Button
                  label="Cancel"
                  kind="plain"
                  onPress={() => setPasting(false)}
                />
              </View>
            </Block>
          </Section>
        ) : (
          <Button
            label="Paste CSV instead"
            kind="plain"
            onPress={() => setPasting(true)}
          />
        ))}
    </>
  );
}

function Reading({ name }: { name: string }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View style={styles.center} accessibilityLiveRegion="polite">
      <ActivityIndicator color={c.primary} size="large" />
      <Text style={styles.body}>Reading {name}…</Text>
    </View>
  );
}

function NotReady({ onReady }: { onReady: () => void }) {
  const styles = useStyles();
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
    <>
      <Intro />
      <Section title="One thing first">
        <Block>
          <Text style={styles.h2}>Finish your first sync</Text>
          <Text style={styles.body}>
            Finish your first sync before importing so we don't duplicate
            workouts already on the server.
          </Text>
          {stillWaiting && (
            <Note
              tone="warn"
              text="Still waiting on the server. Check your connection and try again."
            />
          )}
          <View style={styles.actions}>
            <Button
              label="Sync now"
              kind="primary"
              busy={syncing}
              onPress={() => void syncNow()}
            />
          </View>
        </Block>
      </Section>
    </>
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
  const styles = useStyles();
  return (
    <>
      <Section title="Couldn't import" footer={name}>
        <Block>
          <Text
            style={[styles.h2, styles.errorTitle]}
            accessibilityRole="alert"
          >
            {title}
          </Text>
          <Text style={styles.body}>{body}</Text>
        </Block>
      </Section>
      <Button label={retryLabel} kind="primary" onPress={onRetry} />
    </>
  );
}

function PreviewStep({
  name,
  counts,
  maybeHelp,
  onImport,
  onPickAnother,
}: {
  name: string;
  counts: HevyImportCounts;
  maybeHelp: readonly HevyMaybeHelp[];
  /** `addedWasHelp` is null when there was nothing to ask. */
  onImport: (include: boolean, addedWasHelp: boolean | null) => void;
  onPickAnother: () => void;
}) {
  const styles = useStyles();
  const [include, setInclude] = useState(false);
  const [wasHelp, setWasHelp] = useState<boolean | null>(null);
  const n = importCount(counts, include);
  const ask = helpToAsk(maybeHelp, include);
  const unanswered = ask.length > 0 && wasHelp === null;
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
      <Section title="In this file" footer={name}>
        <CountRow label="Workouts in file" value={counts.workoutsInFile} />
        <Divider />
        <CountRow label="Ready to import" value={counts.toImport} strong />
        {counts.alreadyImported > 0 && (
          <>
            <Divider />
            <CountRow
              label="Already imported"
              value={counts.alreadyImported}
              hint="On this phone from an earlier import"
            />
          </>
        )}
        {counts.deletedBefore > 0 && (
          <>
            <Divider />
            <CountRow
              label="Skipped, deleted before"
              value={counts.deletedBefore}
              hint="You deleted these after an earlier import"
            />
          </>
        )}
        {counts.unreadable > 0 && (
          <>
            <Divider />
            <CountRow
              label="Unreadable"
              value={counts.unreadable}
              hint="Their start time couldn't be read"
            />
          </>
        )}
        {counts.afterFirstLiteWorkout > 0 && (
          <>
            <Divider />
            <CountRow
              label="After you started lite"
              value={counts.afterFirstLiteWorkout}
              hint={
                since
                  ? `From ${since} on, probably logged in both apps`
                  : "Probably logged in both apps"
              }
            />
          </>
        )}
      </Section>
      {counts.afterFirstLiteWorkout > 0 && (
        <View style={styles.toggleRow}>
          <Text style={styles.toggleText}>
            Also import {plural(counts.afterFirstLiteWorkout, "workout")} from
            after you started using lite
          </Text>
          <Toggle
            value={include}
            onValueChange={(on) => {
              setInclude(on);
              // The answer was only for the exercises you saw.
              if (helpToAsk(maybeHelp, on).length > ask.length)
                setWasHelp(null);
            }}
            accessibilityLabel={`Also import ${plural(counts.afterFirstLiteWorkout, "workout")} from after you started using lite`}
          />
        </View>
      )}
      {ask.length > 0 && (
        <WasItHelp exercises={ask} value={wasHelp} onChange={setWasHelp} />
      )}
      {recheck && (
        <Note text="Nothing new to import. If an earlier import of this file stopped partway, Recheck PRs finishes it." />
      )}
      <Button
        label={
          n > 0
            ? `Will import ${plural(n, "workout")}`
            : recheck
              ? "Recheck PRs"
              : "Nothing new to import"
        }
        kind="primary"
        disabled={(n === 0 && !recheck) || unanswered}
        accessibilityHint={
          unanswered ? "First say if the weight was help" : undefined
        }
        onPress={() => onImport(include, ask.length > 0 ? wasHelp : null)}
      />
      <Button
        label="Choose another file"
        kind="plain"
        onPress={onPickAnother}
      />
    </>
  );
}

/** Hevy writes help and added weight the same way, so only you know which it was. Asked once for the file. */
function WasItHelp({
  exercises,
  value,
  onChange,
}: {
  exercises: readonly HevyMaybeHelp[];
  value: boolean | null;
  onChange: (wasHelp: boolean) => void;
}) {
  const styles = useStyles();
  const { weightUnit } = useAppStore();
  return (
    <Section title="Was the weight help?">
      <Block>
        {exercises.map((e) => {
          const weight = formatWeight(e.weightG, weightUnit);
          const set = e.reps === null ? weight : `${weight} × ${e.reps}`;
          return (
            <View
              key={e.title}
              style={styles.helpRow}
              accessible
              accessibilityLabel={`${e.title}, ${set}`}
            >
              <Text style={styles.helpName}>{e.title}</Text>
              <Text style={styles.body}>{set}</Text>
            </View>
          );
        })}
        <OwnWeightPicker
          label="Was the weight help?"
          kinds={["weightedBodyweight", "assistedBodyweight"]}
          value={
            value === null
              ? null
              : value
                ? "assistedBodyweight"
                : "weightedBodyweight"
          }
          onChange={(kind) => onChange(kind === "assistedBodyweight")}
        />
      </Block>
    </Section>
  );
}

function Running({ progress }: { progress: HevyImportProgress }) {
  const styles = useStyles();
  const label = phaseLabel(progress.phase);
  return (
    <Section title="Importing">
      <Block>
        <Text style={styles.h2} accessibilityLiveRegion="polite">
          {label}
        </Text>
        <ProgressBar fraction={progressFraction(progress)} label={label} />
        <Text style={styles.body}>
          {progress.workoutsDone.toLocaleString("en-US")} of{" "}
          {plural(progress.workoutsTotal, "workout")} ·{" "}
          {plural(progress.setsImported, "set")}
        </Text>
        <Note text="Stay on this screen until it finishes. Workouts written so far are saved, so if lite closes, run the import again to pick up the rest." />
      </Block>
    </Section>
  );
}

function Done({ result }: { result: HevyImportResult }) {
  const styles = useStyles();
  const router = useRouter();
  const skipped: { label: string; value: number }[] = [
    { label: "Already imported", value: result.skippedAlreadyImported },
    { label: "Deleted before", value: result.skippedDeletedBefore },
    {
      label: "After you started lite",
      value: result.skippedAfterFirstLiteWorkout,
    },
    { label: "Unreadable", value: result.skippedUnreadable },
  ].filter((s) => s.value > 0);

  return (
    <>
      <View style={styles.doneHero}>
        <View style={styles.doneCheck}>
          <Icon name="check" size="large" color="onAccent" />
        </View>
        <Text style={styles.h1} accessibilityRole="header">
          {result.workoutsImported > 0
            ? `Imported ${plural(result.workoutsImported, "workout")}`
            : "Nothing new to import"}
        </Text>
        <Text style={[styles.body, styles.centerText]}>
          {result.workoutsImported > 0
            ? "They're in your history now and upload to the server in the background."
            : result.skippedAlreadyImported > 0 &&
                result.skippedDeletedBefore === 0 &&
                result.skippedAfterFirstLiteWorkout === 0 &&
                result.skippedUnreadable === 0
              ? "Everything in this file is already on this phone."
              : "Every workout in this file was skipped. The counts below say why."}
        </Text>
      </View>
      <Section title="Imported">
        <CountRow label="Workouts" value={result.workoutsImported} strong />
        <Divider />
        <CountRow label="Exercises" value={result.entriesImported} />
        <Divider />
        <CountRow label="Sets" value={result.setsImported} />
        <Divider />
        <CountRow
          label="Custom exercises created"
          value={result.customExercisesCreated}
          hint="Hevy names with no match in lite's library"
        />
        {result.customExercisesReused > 0 && (
          <>
            <Divider />
            <CountRow
              label="Custom exercises reused"
              value={result.customExercisesReused}
            />
          </>
        )}
        {result.prPatches > 0 && (
          <>
            <Divider />
            <CountRow
              label="PRs updated on existing sets"
              value={result.prPatches}
            />
          </>
        )}
      </Section>
      {skipped.length > 0 && (
        <Section title="Skipped">
          {skipped.map((s, i) => (
            <View key={s.label}>
              {i > 0 && <Divider />}
              <CountRow label={s.label} value={s.value} />
            </View>
          ))}
        </Section>
      )}
      <Button
        haptic="none"
        label="Go to Home"
        kind="primary"
        onPress={() => router.dismissTo("/")}
      />
      <Button
        haptic="none"
        label="Back to Settings"
        kind="plain"
        onPress={() => router.back()}
      />
    </>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  screen: { padding: 16, paddingBottom: 48, gap: 20 },
  intro: { gap: 6 },
  h1: { fontSize: 24, fontWeight: "700" },
  h2: { fontSize: 18, fontWeight: "600" },
  body: { fontSize: 15, lineHeight: 21, color: c.muted },
  error: { fontSize: 14, color: c.error },
  errorTitle: { color: c.error },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  stepNum: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.secondary,
  },
  stepNumText: { fontSize: 13, fontWeight: "700" },
  stepText: { flex: 1, fontSize: 15, lineHeight: 21 },
  paste: {
    minHeight: 140,
    maxHeight: 260,
    borderRadius: 8,
    padding: 12,
    fontSize: 13,
    color: c.text,
    backgroundColor: c.background,
    textAlignVertical: "top",
  },
  center: { alignItems: "center", gap: 16, paddingVertical: 48 },
  centerText: { textAlign: "center" },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: 8,
    backgroundColor: c.surface,
  },
  helpRow: { flexDirection: "row", flexWrap: "wrap", columnGap: 12 },
  helpName: { flexGrow: 1, flexShrink: 1, fontSize: 15, lineHeight: 21 },
  toggleText: { flex: 1, fontSize: 15, lineHeight: 21 },
  doneHero: { alignItems: "center", gap: 8, paddingTop: 8 },
  doneCheck: {
    width: 64,
    height: 64,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.accent,
  },
}));
