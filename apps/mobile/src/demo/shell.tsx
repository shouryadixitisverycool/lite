import type { ReactNode } from "react";

/** Only the browser demo has a frame around the app. */
export function DemoShell({ children }: { children: ReactNode }) {
  return children;
}
