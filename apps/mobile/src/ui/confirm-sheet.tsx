import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Keyboard, ScrollView, type TextInstance, View } from "react-native";
import { BottomSheet } from "./bottom-sheet";
import { Button } from "./button";
import {
  addQuestionHost,
  dropQuestion,
  type Question,
  useQuestion,
} from "./question";
import { focusScreenReader } from "./screen-reader";
import { Text, themedStyles } from "./theme";

/**
 * Shows what `confirmAction` asks. There's one in the app and one in
 * onboarding, so signing in or out takes the open question away, as a no.
 */
export function ConfirmHost({
  screen,
}: {
  /** The screen's path. Leaving it is a no too. */
  screen?: string;
}) {
  const question = useQuestion();
  // A layout effect, so a screen that asks in its first effect finds it.
  useLayoutEffect(addQuestionHost, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the screen changes.
  useEffect(() => dropQuestion, [screen]);
  return question && <ConfirmSheet key={question.id} question={question} />;
}

function ConfirmSheet({ question }: { question: Question }) {
  const styles = useStyles();
  const title = useRef<TextInstance>(null);
  const [room, setRoom] = useState(0);
  const [height, setHeight] = useState(0);
  // Only for text too large to fit, so it doesn't take the drag that closes the sheet.
  const scrolls = height > room + 1;
  const no = () => question.answer(false);
  // One that's already up would cover the buttons.
  useEffect(() => Keyboard.dismiss(), []);
  return (
    <BottomSheet
      testID="confirm-sheet"
      question
      scrolls={scrolls}
      style={styles.sheet}
      closeLabel={null}
      onShow={() => focusScreenReader(title.current)}
      onClose={no}
    >
      <ScrollView
        testID="confirm-sheet-scroll"
        style={styles.scroll}
        bounces={false}
        scrollEnabled={scrolls}
        onLayout={(e) => setRoom(e.nativeEvent.layout.height)}
        onContentSizeChange={(_, h) => setHeight(h)}
      >
        <View style={styles.form}>
          <Text ref={title} role="heading" accessibilityRole="header">
            {question.title}
          </Text>
          {question.message !== undefined && (
            <Text style={styles.message}>{question.message}</Text>
          )}
          <View style={styles.buttons}>
            <Button label="Cancel" kind="plain" onPress={no} />
            <Button
              label={question.confirm}
              kind={question.destructive ? "danger" : "primary"}
              haptic={question.haptic ?? "tap"}
              onPress={() => question.answer(true)}
            />
          </View>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}

const useStyles = themedStyles((c) => ({
  sheet: { maxHeight: "90%" },
  scroll: { flexGrow: 0 },
  form: { gap: 12 },
  message: {
    fontSize: 16,
    lineHeight: 22,
    color: c.muted,
    paddingBottom: 8,
  },
  // Large text puts the buttons under each other.
  buttons: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
}));
