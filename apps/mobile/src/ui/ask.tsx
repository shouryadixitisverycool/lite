// Questions and bad news, asked by the app itself instead of a system dialog,
// so they look the same on every platform and work in the web preview.
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Haptic } from "./haptic";
import { Bar, Sheet, T } from "./kit";

export interface Question {
  title: string;
  message?: string | undefined;
  /** The word on the button that does it. Without one there's only a way out. */
  confirm?: string | undefined;
  cancel?: string | undefined;
  destructive?: boolean | undefined;
}

type Asked = Question & { answer(yes: boolean): void };
let show: ((q: Asked) => void) | null = null;

export function ask(q: Question): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) return resolve(false);
    if (q.confirm === undefined || q.destructive) Haptic.refuse();
    show({ ...q, answer: resolve });
  });
}

/** Rendered once at the root. Questions queue up behind each other. */
export function AskHost() {
  const [queue, setQueue] = useState<Asked[]>([]);
  useEffect(() => {
    show = (q) => setQueue((all) => [...all, q]);
    return () => {
      show = null;
    };
  }, []);
  const q = queue[0];
  const last = useRef(q);
  if (q) last.current = q;
  const shown = q ?? last.current;
  const answer = (yes: boolean) => {
    q?.answer(yes);
    setQueue((all) => all.slice(1));
  };
  return (
    <Sheet
      visible={q !== undefined}
      onClose={() => answer(false)}
      title={shown?.title}
    >
      {shown?.message ? <T>{shown.message}</T> : null}
      <View style={{ flexDirection: "row", gap: 10, marginTop: 8 }}>
        <View style={{ flex: 1 }}>
          <Bar
            tone="pad"
            label={shown?.cancel ?? (shown?.confirm ? "Cancel" : "OK")}
            onPress={() => answer(false)}
          />
        </View>
        {shown?.confirm ? (
          <View style={{ flex: 1 }}>
            <Bar
              tone="solid"
              label={shown.confirm}
              {...(shown.destructive && { icon: "trash" as const })}
              onPress={() => answer(true)}
            />
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}
