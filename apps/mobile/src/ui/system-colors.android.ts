import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import { MATERIAL_ROLES, type MaterialColors } from "./material-you";
import type { Scheme } from "./palettes";

/** expo-router's native half, which reads any Material 3 colour for either scheme. */
interface RouterModule {
  Material3DynamicColor?(name: string, scheme: Scheme): string | null;
}

/** Android 12 is the first with colours from the wallpaper. */
const FIRST_API = 31;

function readScheme(
  router: RouterModule,
  scheme: Scheme,
): MaterialColors | null {
  const colors: Partial<MaterialColors> = {};
  for (const role of MATERIAL_ROLES) {
    // #RRGGBB, or #AARRGGBB should it ever carry its alpha.
    const hex = router
      .Material3DynamicColor?.(role, scheme)
      ?.match(/^#(?:[0-9a-f]{2})?([0-9a-f]{6})$/i)?.[1];
    if (!hex) return null;
    colors[role] = `#${hex.toUpperCase()}`;
  }
  return colors as MaterialColors;
}

export function readSystemColors(): Record<Scheme, MaterialColors> | null {
  if (Number(Platform.Version) < FIRST_API) return null;
  try {
    const router = requireOptionalNativeModule<RouterModule>("ExpoRouter");
    if (!router) return null;
    const light = readScheme(router, "light");
    const dark = readScheme(router, "dark");
    return light && dark && { light, dark };
  } catch {
    return null;
  }
}
