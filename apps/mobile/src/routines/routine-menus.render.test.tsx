import { expect, it, jest } from "@jest/globals";
import type { RoutineFolderView, RoutineSummary, Uuid } from "@lite/core";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { useRef } from "react";
import { Text, View, type ViewInstance } from "react-native";
import { Pressable } from "@/ui/pressable";
import type { useRoutineActions } from "./actions";
import { useRoutineMenus } from "./routine-menus";

type Actions = ReturnType<typeof useRoutineActions>;
const PUSH = { id: "r1" as Uuid, name: "Push", folderId: null };
const LEGS = { id: "f1" as Uuid, name: "Legs", routineCount: 0 };

/** A page of its own, with a button that's nothing like a card's dots. */
function Page({
  busy = null,
  onEdit = () => {},
}: {
  busy?: Actions["busy"];
  onEdit?: (id: Uuid) => void;
}) {
  const button = useRef<ViewInstance>(null);
  const menus = useRoutineMenus({
    folders: [LEGS],
    actions: { busy } as Actions,
    onEdit,
  });
  return (
    <View>
      <Pressable
        ref={button}
        onPress={() =>
          menus.openRoutine(PUSH as RoutineSummary, button.current)
        }
      >
        <Text>Routine</Text>
      </Pressable>
      <Pressable
        onPress={() =>
          menus.openFolder(LEGS as RoutineFolderView, button.current)
        }
      >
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
