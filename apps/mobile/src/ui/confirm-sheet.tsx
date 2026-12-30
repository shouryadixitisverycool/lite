import { useEffect, useLayoutEffect, useRef } from "react";
import { ScrollView, type TextInstance } from "react-native";
import { BottomSheet } from "./bottom-sheet";
import { ConfirmForm } from "./confirm-form";
import {
  addQuestionHost,
  dropQuestion,
  type Question,
  useQuestion,
} from "./question";
import { focusScreenReader } from "./screen-reader";
import { themedStyles } from "./theme";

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
  const no = () => question.answer(false);
  return (
    <BottomSheet
      testID="confirm-sheet"
      question
      style={styles.sheet}
      closeLabel={null}
      onShow={() => focusScreenReader(title.current)}
      onClose={no}
    >
      <ScrollView style={styles.scroll} bounces={false}>
        <ConfirmForm
          title={question.title}
          titleRef={title}
          message={question.message}
          confirmLabel={question.confirm}
          destructive={question.destructive === true}
          haptic={question.haptic}
          onConfirm={() => question.answer(true)}
          onClose={no}
        />
      </ScrollView>
    </BottomSheet>
  );
}

const useStyles = themedStyles(() => ({
  sheet: { maxHeight: "90%" },
  scroll: { flexGrow: 0 },
}));
