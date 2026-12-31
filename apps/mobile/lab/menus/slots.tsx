// Which menus the copied workout and editor screens show. The app's own, unless a version puts another in.
import { type ComponentType, createContext } from "react";
import { ActionSheet } from "@/workout/components";
import { RestPresets } from "@/workout/rest-bar";
import type { RestNowProps } from "./rest-menus";
import type { SetMenuProps } from "./set-menu";

export const Slots = createContext<{
  SetMenu: ComponentType<SetMenuProps>;
  RestNow: ComponentType<RestNowProps>;
}>({
  SetMenu: ActionSheet as ComponentType<SetMenuProps>,
  RestNow: RestPresets,
});
