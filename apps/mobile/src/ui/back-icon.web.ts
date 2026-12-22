/** Web tints the arrow and always loads an image's 1x file, so it gets one large enough for any screen. */
const icon = {
  type: "image",
  source: require("../../assets/images/back-web.png"),
} as const;

export const backIcon = { light: icon, dark: icon };
