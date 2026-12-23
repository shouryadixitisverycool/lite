import {
  type HevyImportCounts,
  type HevyImportResult,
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
import { Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppStore } from "@/data/app-store";
import { groupDigits } from "@/friends/stats";
import { Glyph } from "@/iron/glyph";
import { Fault, Field, Pad, Screen } from "@/iron/kit";
import { PLATES } from "@/iron/load";
import { Num } from "@/iron/parts";
import type { NodeSpec } from "@/iron/stage";
import { useStage } from "@/iron/use-stage";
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
import { Haptic } from "@/ui/haptic";
import { Text, themedStyles, useColors } from "@/ui/theme";

const HERO = 270;
/** Plates that fall in the crate while it fills. */
const FILL = 9;

/**
 * Your Hevy history arrives in a crate (docs/sync/import.md). Pick the file,
 * check what's in it, watch it fill.
 */
export default function ImportHevyScreen() {
  const styles = useStyles();
  const { width } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const app = useAppStore();
  const { step, setStep, preview, run, reset } = useHevyImport();
  const running = step.kind === "running";
  const reading = step.kind === "reading";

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
    notify("Still importing", "Stay here until it's done."),
  );

  const filled =
    step.kind === "done"
      ? FILL
      : step.kind === "running"
        ? Math.floor(progressFraction(step.progress) * FILL)
        : 0;
  const nodes = useMemo((): NodeSpec[] => {
    const x = width / 2;
    const y = top + 52 + HERO * 0.62;
    const size = Math.min(76, width * 0.19);
    return [
      {
        id: "crate",
        model: { kind: "crate" },
        pos: [x, y, 0],
        rot: [-0.55, -0.5, 0],
        size,
        heft: 0.6,
        from: { pos: [x, y - 600, 0] },
        exit: { pos: [x, y - 700, 0], fade: 0 },
        // Someone's going through it.
        drive: reading
          ? (t) => ({
              rot: [0, 0.05 * Math.sin(t * 5), 0.07 * Math.sin(t * 9)],
            })
          : undefined,
        shadow: { y: y + size * 0.9, w: size * 1.9 },
      },
      ...Array.from({ length: filled }, (_, i): NodeSpec => {
        const spec = PLATES.kg[i % 5] as (typeof PLATES)["kg"][0];
        return {
          id: `in-${i}`,
          parent: "crate",
          model: { kind: "plate", spec },
          pos: [-1.3 + i * 0.3, -0.1, ((i * 7) % 3) * 0.08 - 0.08],
          rot: [0.2 * ((i % 3) - 1), 0.08 * ((i % 4) - 1.5), 0.05],
          size: 0.86,
          from: { pos: [-1.3 + i * 0.3, -6, 0] },
          heft: 0.7,
          onSeat: () => Haptic.plateOn(0.5),
        };
      }),
    ];
  }, [width, top, filled, reading]);
  useStage(nodes);

  return (
    <Screen title="Hevy" onBack={running ? undefined : "auto"}>
      <View style={styles.hero} pointerEvents="none" />
      <View style={[styles.flex, styles.body, { paddingBottom: 14 + bottom }]}>
        <StepView step={step} preview={preview} run={run} reset={reset} />
      </View>
    </Screen>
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
  const styles = useStyles();
  switch (step.kind) {
    case "pick":
      return <PickStep onFile={preview} />;
    case "reading":
      return (
        <View
          style={styles.flex}
          accessible
          accessibilityLabel={`Reading ${step.name}`}
        />
      );
    case "not_ready":
      return (
        <NotReady
          onReady={() => (step.file ? void preview(step.file) : reset())}
        />
      );
    case "format_error":
      return (
        <Step
          action={
            <Go glyph="inbox" label="Choose another file" onPress={reset} />
          }
        >
          <Text style={styles.h1} accessibilityRole="alert">
            {step.title}
          </Text>
          <Text style={styles.muted}>{step.body}</Text>
        </Step>
      );
    case "failed":
      return (
        <Step
          action={
            <Go
              glyph="sync"
              label="Try again"
              onPress={() => void preview(step.file)}
            />
          }
        >
          <Text style={styles.h1} accessibilityRole="alert">
            Import didn't finish
          </Text>
          <Text style={styles.muted}>{step.message}</Text>
        </Step>
      );
    case "preview":
      return (
        <PreviewStep
          counts={step.counts}
          onImport={(include) => void run(include)}
          onPickAnother={reset}
        />
      );
    case "running":
      return (
        <View
          style={styles.step}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={`${phaseLabel(step.progress.phase)}, ${step.progress.workoutsDone} of ${plural(step.progress.workoutsTotal, "workout")}`}
          accessibilityValue={{
            min: 0,
            max: 100,
            now: Math.round(progressFraction(step.progress) * 100),
          }}
        >
          <Num
            size={96}
            value={groupDigits(step.progress.workoutsDone)}
            label={`of ${plural(step.progress.workoutsTotal, "workout")}`}
          />
        </View>
      );
    case "done":
      return <Done result={step.result} />;
  }
}

/** What a step says, and its one pad at the bottom under the thumb. */
function Step({
  children,
  action,
}: {
  children: ReactNode;
  action: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.flex}>
      <View style={styles.step}>{children}</View>
      <View style={styles.flex} />
      <View style={styles.actions}>{action}</View>
    </View>
  );
}

function Go({
  glyph,
  label,
  text,
  busy = false,
  disabled = false,
  onPress,
}: {
  glyph: "inbox" | "sync" | "check" | "down";
  /** Spoken. */
  label: string;
  /** Written, when the shape alone isn't enough. */
  text?: string | undefined;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pad
      style={styles.flex}
      kind="iron"
      tall
      glyph={glyph}
      label={text}
      accessibilityLabel={label}
      busy={busy}
      disabled={disabled}
      onPress={onPress}
    />
  );
}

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

  if (pasting)
    return (
      <Step
        action={
          <>
            <Pad
              tall
              glyph="close"
              accessibilityLabel="Cancel"
              onPress={() => setPasting(false)}
            />
            <Go
              glyph="check"
              label="Preview import"
              disabled={!pasted.trim()}
              onPress={() => void onFile({ name: "Pasted CSV", text: pasted })}
            />
          </>
        }
      >
        <Field
          label="CSV text"
          value={pasted}
          onChangeText={setPasted}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          style={{ height: 160, paddingVertical: 12, fontSize: 16 }}
        />
      </Step>
    );
  return (
    <Step
      action={
        <>
          {canPasteCsv && (
            <Pad
              tall
              glyph="note"
              accessibilityLabel="Paste CSV instead"
              onPress={() => setPasting(true)}
            />
          )}
          <Go
            glyph="inbox"
            label="Choose CSV file"
            text="CSV"
            busy={picking}
            onPress={() => void choose()}
          />
        </>
      }
    >
      {/* Hevy's own menu names, so this path can be followed word for word. */}
      <PathLine words={["Hevy", "Profile", "Settings"]} />
      <PathLine words={["Export & import data", "Export workouts"]} />
      {error && <Fault>{error}</Fault>}
    </Step>
  );
}

function PathLine({ words }: { words: readonly string[] }) {
  const styles = useStyles();
  const c = useColors();
  return (
    <View
      style={styles.path}
      accessible
      accessibilityLabel={words.join(", then ")}
    >
      {words.map((w, i) => (
        <View key={w} style={styles.path}>
          {i > 0 && <Glyph name="next" size={16} color={c.muted} />}
          <Text style={styles.word}>{w}</Text>
        </View>
      ))}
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
    setStillWaiting(true);
  };

  return (
    <Step
      action={
        <Go
          glyph="sync"
          label="Sync now"
          busy={syncing}
          onPress={() => void syncNow()}
        />
      }
    >
      <NotReadyText waiting={stillWaiting} />
    </Step>
  );
}

const UNREACHABLE = "Still can't reach the server.";

function NotReadyText({ waiting }: { waiting: boolean }) {
  const styles = useStyles();
  return (
    <>
      <Text style={styles.h1}>Sync first</Text>
      <Text style={styles.muted}>So nothing on the server gets doubled.</Text>
      {waiting && <Fault>{UNREACHABLE}</Fault>}
    </>
  );
}

function PreviewStep({
  counts,
  onImport,
  onPickAnother,
}: {
  counts: HevyImportCounts;
  onImport: (include: boolean) => void;
  onPickAnother: () => void;
}) {
  const styles = useStyles();
  const c = useColors();
  const [include, setInclude] = useState(false);
  const n = importCount(counts, include);
  // The PR pass runs at the end of every import, even an empty one, so a run
  // that died before it finishes here (docs/sync/import.md).
  const recheck = n === 0 && counts.alreadyImported > 0;
  const skipped = [
    { label: "here already", value: counts.alreadyImported },
    { label: "you deleted", value: counts.deletedBefore },
    { label: "unreadable", value: counts.unreadable },
  ].filter((s) => s.value > 0);
  const after = counts.afterFirstLiteWorkout;
  return (
    <Step
      action={
        <>
          <Pad
            tall
            glyph="inbox"
            accessibilityLabel="Choose another file"
            onPress={onPickAnother}
          />
          <Go
            glyph={recheck ? "sync" : "down"}
            text={n > 0 ? groupDigits(n) : recheck ? "PRs" : undefined}
            label={
              n > 0
                ? `Import ${plural(n, "workout")}`
                : recheck
                  ? "Recheck PRs"
                  : "Nothing new to import"
            }
            disabled={n === 0 && !recheck}
            onPress={() => onImport(include)}
          />
        </>
      }
    >
      <Num
        size={96}
        value={groupDigits(n)}
        label={`of ${plural(counts.workoutsInFile, "workout")}`}
        say={`${n} of ${plural(counts.workoutsInFile, "workout")} to import`}
      />
      <View style={styles.row}>
        {skipped.map((s) => (
          <Num
            key={s.label}
            size={30}
            value={groupDigits(s.value)}
            label={s.label}
          />
        ))}
      </View>
      {after > 0 && (
        <Pressable
          onPress={() => {
            Haptic.click();
            setInclude((i) => !i);
          }}
          accessibilityRole="switch"
          accessibilityState={{ checked: include }}
          accessibilityLabel={`Also import ${plural(after, "workout")} from after you started using lite`}
          style={[styles.switch, include && styles.switchOn]}
        >
          <Glyph
            name={include ? "check" : "plus"}
            size={26}
            color={include ? c.onPrimary : c.text}
          />
          <Text style={[styles.word, include && { color: c.onPrimary }]}>
            {after} since you started lite
          </Text>
        </Pressable>
      )}
    </Step>
  );
}

function Done({ result }: { result: HevyImportResult }) {
  const styles = useStyles();
  const router = useRouter();
  const skipped =
    result.skippedAlreadyImported +
    result.skippedDeletedBefore +
    result.skippedAfterFirstLiteWorkout +
    result.skippedUnreadable;
  return (
    <Step
      action={
        <Go
          glyph="check"
          label="Go to Home"
          onPress={() => router.dismissTo("/")}
        />
      }
    >
      <Num
        size={96}
        value={groupDigits(result.workoutsImported)}
        label={result.workoutsImported === 1 ? "workout in" : "workouts in"}
        say={`${plural(result.workoutsImported, "workout")} imported`}
      />
      <View style={styles.row}>
        <Num size={30} value={groupDigits(result.setsImported)} label="sets" />
        <Num
          size={30}
          value={groupDigits(result.entriesImported)}
          label="exercises"
        />
        {result.customExercisesCreated > 0 && (
          <Num
            size={30}
            value={groupDigits(result.customExercisesCreated)}
            label="new custom"
          />
        )}
        {skipped > 0 && (
          <Num size={30} value={groupDigits(skipped)} label="skipped" />
        )}
      </View>
    </Step>
  );
}

const useStyles = themedStyles((c) => ({
  flex: { flex: 1 },
  // The crate stands here, on the stage behind.
  hero: { height: HERO },
  body: { paddingHorizontal: 20 },
  step: { gap: 12 },
  actions: { flexDirection: "row", gap: 10, marginHorizontal: -6 },
  h1: { fontSize: 36, lineHeight: 40, fontWeight: "800" },
  muted: { fontSize: 19, color: c.muted },
  path: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  word: { fontSize: 22 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 26 },
  switch: {
    minHeight: 56,
    borderRadius: 10,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: c.well,
  },
  switchOn: { backgroundColor: c.primary },
}));
