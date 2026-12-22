import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Share } from "react-native";
import {
  button,
  id,
  ME,
  open,
  phone,
  press,
  row,
  rows,
  SERVER_URL,
  server,
  type,
  useTestApp,
} from "@/test-app";

// While set, the importer waits on it between workouts, so a test can see it run.
let mockGate: Promise<void> | null = null;
jest.mock("@lite/core", () => {
  const actual = jest.requireActual<typeof import("@lite/core")>("@lite/core");
  return {
    ...actual,
    previewHevyCsvImport: (
      text: string,
      options: Parameters<typeof actual.previewHevyCsvImport>[1],
    ) =>
      actual.previewHevyCsvImport(text, {
        ...options,
        maxRowsPerTransaction: 1,
        yieldToUi: async () => {
          if (mockGate) await mockGate;
        },
      }),
  };
});

const FIRST = id("a1");
const HEVY_CSV = [
  "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe",
  // Two workouts from before the first lite one, on 1 June 2024, and one after.
  ...(
    [
      ["Push", "2024-01-15", "Bench Press (Barbell)", 0, 60, 8],
      ["Push", "2024-01-15", "Bench Press (Barbell)", 1, 62.5, 6],
      ["Push", "2024-01-15", "Zercher Carry", 0, 40, 1],
      ["Push", "2024-02-10", "Bench Press (Barbell)", 0, 65, 5],
      ["Legs", "2024-07-01", "Squat (Barbell)", 0, 100, 5],
    ] as const
  ).map(
    ([title, day, exercise, set, kg, reps]) =>
      `"${title}","${day} 07:00","${day} 08:00","","${exercise}","","",${set},normal,${kg},${reps},,,`,
  ),
].join("\n");

const signedIn = () => phone.secure.has("session");
const synced = () => screen.findByRole("button", { name: /^Synced/ });
const imported = () => rows("SELECT id FROM workouts WHERE source='hevy'");

/** Answers the question on top. Its button can share a name with the one under it. */
const answer = async (question: string, name: string) => {
  await screen.findByText(question);
  const top = screen.getAllByRole("button", { name }).at(-1);
  if (top) await fireEvent.press(top);
};

function useSettingsApp() {
  useTestApp();
  beforeEach(() => {
    mockGate = null;
    phone.kv.set("splashSeen", "1");
    server.workouts = [
      {
        id: FIRST,
        ownerId: ME,
        updatedAt: "2024-06-01T11:00:00.000Z",
        title: "First lite workout",
        notes: null,
        startedAt: "2024-06-01T10:00:00.000Z",
        finishedAt: "2024-06-01T11:00:00.000Z",
        routineId: null,
        source: "app",
        entries: [],
      },
    ];
  });
}

describe("settings", () => {
  useSettingsApp();
  const profile = () => row("SELECT * FROM profiles WHERE id=?", ME);

  it("saves your name and unit", async () => {
    await open("/settings");
    await type("Name your friends see", "  ");
    await press("Save name");
    expect(profile()?.display_name).not.toBe("");
    await press("Keep the old name");
    await type("Name your friends see", "  Alex B ");
    await press("Save name");
    expect(
      await screen.findByText("Saved. Friends see it after the next sync."),
    ).toBeTruthy();
    expect(profile()?.display_name).toBe("Alex B");

    await press("Pounds", "radio");
    await waitFor(() => expect(profile()?.weight_unit).toBe("lb"));
    await waitFor(() =>
      expect(server.pushed.map((op) => op.entity)).toContain("profile"),
    );
  });

  it("lists changes that couldn't sync until you clear them", async () => {
    await open("/settings");
    await synced();
    for (const [n, entity, message] of [
      ["e1", "set", "reps must be between 0 and 1000"],
      ["e2", "workout", "The workout was deleted"],
    ] as const)
      phone.db
        ?.prepare(
          "INSERT INTO sync_errors (id, op_id, entity, row_id, code, message, created_at) VALUES (?, ?, ?, ?, 'invalid_field', ?, ?)",
        )
        .run(id(n), id(`${n}1`), entity, id(`${n}2`), message, Date.now());
    phone.db
      ?.prepare("UPDATE sync_meta SET hevy_deleted_skipped_ids_json=?")
      .run(JSON.stringify(["a", "b", "c"]));
    await press(/^Synced/);
    await press(/^2 changes couldn't sync/);
    expect(
      screen.getByRole("button", {
        name: "Import from Hevy. 3 workouts skipped because you deleted them",
      }),
    ).toBeTruthy();
    await press("Dismiss Set error: reps must be between 0 and 1000");
    await waitFor(() =>
      expect(rows("SELECT id FROM sync_errors")).toHaveLength(1),
    );
    await press("Clear all");
    await answer("Clear all sync errors?", "Clear all");
    await waitFor(() => expect(screen.queryByText(/couldn't sync/)).toBeNull());
    expect(rows("SELECT id FROM sync_errors")).toEqual([]);
  });

  it("makes a server invite code and shares it", async () => {
    await open("/settings");
    await press("Bring someone to this server");
    expect(await screen.findByText("LIFT-2026")).toBeTruthy();
    expect(screen.getByText(/7 days\. Works once/)).toBeTruthy();
    await press(/^Share/);
    const said = jest.mocked(Share.share).mock.calls[0]?.[0].message;
    expect(said).toContain("LIFT-2026");
    expect(said).toContain(SERVER_URL);
  });

  it("retries the device list and signs another phone out", async () => {
    server.offline = true;
    await open("/settings");
    await screen.findByRole("button", { name: /^Devices/ });
    server.offline = false;
    await press(/^Devices/);
    expect(await screen.findByText("Pixel 8")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revoke Pixel 8" })).toBeNull();
    await press("Revoke iPad Air");
    await answer("Revoke iPad Air?", "Revoke");
    await waitFor(() => expect(screen.queryByText("iPad Air")).toBeNull());
    expect(server.calls).toContain(`DELETE /v1/devices/${id("3")}`);
  });

  it("signs out, keeps your workouts and stops syncing", async () => {
    await open("/settings");
    await synced();
    await press("Sign out");
    await answer("Sign out?", "Sign out");
    await screen.findByLabelText("Password");
    expect(signedIn()).toBe(false);
    expect(row("SELECT id FROM workouts WHERE id=?", FIRST)).toBeTruthy();
    expect(screen.queryByText(/sign-in expired/)).toBeNull();
    const before = server.calls.length;
    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(
      server.calls.slice(before).filter((c) => c.includes("/sync/")),
    ).toEqual([]);
  });

  it("asks again when the server can't be reached to sign out", async () => {
    await open("/settings");
    await synced();
    server.offline = true;
    const signOut = async () => {
      await press(/^Sign out/);
      await answer("Sign out?", "Sign out");
      await screen.findByText("Couldn't reach lite.example.test");
    };
    await signOut();
    await press("Cancel");
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(signedIn()).toBe(true);
    await signOut();
    await press("Sign out anyway");
    await screen.findByLabelText("Password");
    expect(signedIn()).toBe(false);
  });

  it("doesn't ask twice when the server already forgot this phone", async () => {
    await open("/settings");
    await synced();
    server.logoutStatus = 401;
    await press("Sign out");
    await answer("Sign out?", "Sign out");
    await screen.findByLabelText("Password");
    expect(signedIn()).toBe(false);
  });
});

describe("Hevy import", () => {
  useSettingsApp();
  const start = async () => {
    const router = await open("/settings/import-hevy");
    await waitFor(() =>
      expect(row("SELECT id FROM workouts WHERE id=?", FIRST)).toBeTruthy(),
    );
    return router;
  };

  it("waits for the first sync", async () => {
    server.offline = true;
    await open("/settings/import-hevy");
    expect(await screen.findByText("Sync first")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Choose CSV file" }),
    ).toBeNull();
    server.offline = false;
    await press("Sync now");
    await screen.findByRole("button", { name: "Choose CSV file" });
  });

  it("explains a file that isn't a Hevy export", async () => {
    await start();
    phone.picked = {
      name: "strong.csv",
      text: "Date,Workout Name,Exercise Name\n2024-01-01,Push,Bench",
    };
    await press("Choose CSV file");
    expect(
      await screen.findByText("This doesn't look like a Hevy export"),
    ).toBeTruthy();
    expect(screen.getByText("strong.csv")).toBeTruthy();
    await press("Another file");
    await screen.findByRole("button", { name: "Choose CSV file" });
  });

  it("previews, imports with progress, and brings nothing in twice", async () => {
    const router = await start();
    phone.picked = { name: "workouts.csv", text: HEVY_CSV };
    await press("Choose CSV file");
    expect(await screen.findByLabelText(/^workouts to import, 2/)).toBeTruthy();
    await press("Also import 1 workout from after you started using lite");
    let release = () => {};
    mockGate = new Promise<void>((r) => {
      release = r;
    });
    await press("Import 3 workouts");
    expect(await screen.findByRole("progressbar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Another file" })).toBeNull();
    mockGate = null;
    await act(async () => release());
    expect(await screen.findByLabelText("workouts imported, 3")).toBeTruthy();
    expect(screen.getByLabelText("sets, 5")).toBeTruthy();
    expect(screen.getByLabelText("new exercise of your own, 1")).toBeTruthy();
    expect(imported()).toHaveLength(3);
    await waitFor(() =>
      expect(server.pushed.map((op) => op.entity)).toContain("workout"),
    );
    await press("Done");
    await waitFor(() => expect(router.getPathname()).toBe("/"));

    await press("Settings");
    await press(/^Import from Hevy/);
    await press("Choose CSV file");
    expect(await screen.findByLabelText("already here, 3")).toBeTruthy();
    // Finishes the PRs of a run that died early.
    await press("Recheck PRs");
    expect(await screen.findByLabelText("already here, 3")).toBeTruthy();
    await screen.findByRole("button", { name: "Done" });
    expect(imported()).toHaveLength(3);
    expect(button("Done")).toBeTruthy();
  });
});
