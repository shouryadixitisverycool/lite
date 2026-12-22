// Questions and bad news, asked by the app itself instead of a system dialog,
// so they look the same on every platform and work in the web preview.
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { stage } from "@/stage/stage";
import { Haptic } from "./haptic";
import { Bar, RoomContext, Sheet, T } from "./kit";

export interface Question {
  title: string;
  message?: string | undefined;
  /** The word on the button that does it. Without one there's only a way out. */
  confirm?: string | undefined;
  cancel?: string | undefined;
  destructive?: boolean | undefined;
}

type Asked = Question & {
  room: ReturnType<typeof stageRoom>;
  answer(yes: boolean): void;
};
const stageRoom = () => stage.showing;
let show: ((q: Asked) => void) | null = null;

export function ask(q: Question): Promise<boolean> {
  return new Promise((resolve) => {
    if (!show) return resolve(false);
    if (q.confirm === undefined || q.destructive) Haptic.refuse();
    show({ ...q, room: stageRoom(), answer: resolve });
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
  const cancel = shown?.cancel ?? (shown?.confirm ? "Cancel" : "OK");
  // Long words get a line each instead of being cut off.
  const stacked = Math.max(cancel.length, shown?.confirm?.length ?? 0) > 7;
  const cell = stacked ? null : { flex: 1 };
  return (
    <RoomContext value={shown?.room ?? null}>
      <Sheet
        visible={q !== undefined}
        onClose={() => answer(false)}
        title={shown?.title}
      >
        {shown?.message ? <T>{shown.message}</T> : null}
        <View
          style={{
            flexDirection: stacked ? "column-reverse" : "row",
            gap: 10,
            marginTop: 8,
          }}
        >
          <View style={cell}>
            <Bar tone="pad" label={cancel} onPress={() => answer(false)} />
          </View>
          {shown?.confirm ? (
            <View style={cell}>
              <Bar
                tone="solid"
                label={shown.confirm}
                onPress={() => answer(true)}
              />
            </View>
          ) : null}
        </View>
      </Sheet>
    </RoomContext>
  );
}
