import { expect, it, jest } from "@jest/globals";
import type { RoutineFolderView, RoutineSummary, Uuid } from "@lite/core";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useRef } from "react";
import { Text, View, type ViewInstance } from "react-native";
import { Pressable } from "@/ui/pressable";
import type { useRoutineActions } from "./actions";
import { useRoutineMenus } from "./routine-menus";

type Actions = ReturnType<typeof useRoutineActions>;
const PUSH = {
  id: "r1" as Uuid,
  name: "Push",
  folderId: null as Uuid | null,
} as RoutineSummary;
const LEGS = {
  id: "f1" as Uuid,
  name: "Legs",
  routineCount: 0,
} as RoutineFolderView;

/** A page of its own, with a button that's nothing like a card's dots. */
function Page({
  routines = [PUSH],
  folders = [LEGS],
  actions = {},
  busy = null,
  onEdit = () => {},
}: {
  routines?: RoutineSummary[];
  folders?: RoutineFolderView[];
  actions?: Partial<Actions>;
  busy?: Actions["busy"];
  onEdit?: (id: Uuid) => void;
}) {
  const button = useRef<ViewInstance>(null);
  const menus = useRoutineMenus({
    routines,
    folders,
    actions: { ...actions, busy } as Actions,
    onEdit,
  });
  return (
    <View>
      <Pressable
        ref={button}
        onPress={() => menus.openRoutine(PUSH, button.current)}
      >
        <Text>Routine</Text>
      </Pressable>
      <Pressable onPress={() => menus.openFolder(LEGS, button.current)}>
        <Text>Folder</Text>
      </Pressable>
      {menus.card}
    </View>
  );
}

const button = (name: string) => screen.getByRole("button", { name });

it("opens from any button on any page", async () => {
  const onEdit = jest.fn();
  await render(<Page onEdit={onEdit} />);
  await fireEvent.press(screen.getByText("Routine"));
  await fireEvent.press(button("Edit Push"));
  expect(onEdit).toHaveBeenCalledWith("r1");
  expect(screen.queryByRole("button", { name: "Edit Push" })).toBeNull();
  await fireEvent.press(screen.getByText("Folder"));
  expect(button("Rename Legs folder")).toBeTruthy();
});

it("takes no tap while another change is saving", async () => {
  const onEdit = jest.fn();
  await render(
    <Page busy={{ kind: "start", id: "r2" as Uuid }} onEdit={onEdit} />,
  );
  await fireEvent.press(screen.getByText("Routine"));
  for (const name of ["Edit Push", "Duplicate Push", "Delete Push"])
    expect(button(name)).toBeDisabled();
  await fireEvent.press(button("Edit Push"));
  expect(onEdit).not.toHaveBeenCalled();
  // Looking at the folders is fine, picking one isn't.
  await fireEvent.press(button("Folder, None"));
  expect(button("Legs")).toBeDisabled();
});

it("follows what another phone changes, and closes when it's gone", async () => {
  await render(<Page />);
  await fireEvent.press(screen.getByText("Routine"));
  expect(button("Folder, None")).toBeTruthy();
  await screen.rerender(<Page routines={[{ ...PUSH, folderId: LEGS.id }]} />);
  expect(button("Folder, Legs")).toBeTruthy();
  await screen.rerender(<Page routines={[]} />);
  expect(screen.queryByRole("button", { name: "Edit Push" })).toBeNull();

  await fireEvent.press(screen.getByText("Folder"));
  await fireEvent.press(button("Rename Legs folder"));
  await screen.rerender(<Page folders={[]} />);
  expect(screen.queryByLabelText("Folder name")).toBeNull();
  // It doesn't open by itself if the folder comes back.
  await screen.rerender(<Page />);
  expect(screen.queryByLabelText("Folder name")).toBeNull();
});

it("leaves the next menu open when a slow save lands", async () => {
  let land = () => {};
  const renameFolder: Actions["renameFolder"] = () =>
    new Promise((resolve) => {
      land = () => resolve({ ok: true, folderId: LEGS.id });
    });
  await render(<Page actions={{ renameFolder }} />);
  await fireEvent.press(screen.getByText("Folder"));
  await fireEvent.press(button("Rename Legs folder"));
  await fireEvent.press(button("Save"));
  await fireEvent.press(button("Close"));
  await fireEvent.press(screen.getByText("Routine"));
  await act(async () => land());
  expect(button("Edit Push")).toBeTruthy();
});

it("shows what's wrong only with the name it's about", async () => {
  const renameFolder: Actions["renameFolder"] = async () => ({
    ok: false,
    message: "Too long",
  });
  await render(<Page actions={{ renameFolder }} />);
  await fireEvent.press(screen.getByText("Folder"));
  await fireEvent.press(button("Rename Legs folder"));
  await fireEvent.press(button("Save"));
  expect(screen.getByText("Too long")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Folder name"), "Leg day");
  expect(screen.queryByText("Too long")).toBeNull();
});
