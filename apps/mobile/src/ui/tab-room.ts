import { usePathname } from "expo-router";
import { createContext, useContext } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tabForPath } from "./tab-paths";

/** How much of a tab screen's bottom the floating bar covers. Null with the docked bar, which sits under the screens. */
export const TabRoom = createContext<number | null>(null);

/** Extra room at the end of a tab screen's list, so its last row scrolls clear of the floating bar. */
export const useTabRoom = (): number => useContext(TabRoom) ?? 0;

/** How much of the bottom of a screen with no tabs the floating workout card covers. 0 when it isn't there. */
export const CardRoom = createContext(0);

/** `padding` for the end of such a screen's list, so its last row scrolls clear of the card. */
export function useListEnd(padding: number): { paddingBottom: number } {
  return { paddingBottom: padding + useContext(CardRoom) };
}

/**
 * What a tab screen keeps free at its bottom: the floating bar's room, nothing
 * above the docked bar, which carries the inset, or the inset where neither shows.
 */
export function useTabBottom(): number {
  const room = useContext(TabRoom);
  const { bottom } = useSafeAreaInsets();
  const onTab = tabForPath(usePathname()) !== null;
  return room ?? (onTab ? 0 : bottom);
}
