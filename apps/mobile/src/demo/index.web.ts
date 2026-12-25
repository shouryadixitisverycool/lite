/**
 * True only in the public browser demo (scripts/build-demo.mjs). It runs on
 * made-up data in memory, has no sign-in and never calls a server.
 */
export const DEMO: boolean = process.env.EXPO_PUBLIC_DEMO === "1";
