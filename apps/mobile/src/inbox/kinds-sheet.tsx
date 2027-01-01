import { useState } from "react";
import { SwitchRow } from "@/settings/components";
import { PushSwitches } from "@/settings/notifications-section";
import { Field, Rows } from "@/settings/page";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { IconButton } from "@/ui/icon-button";
import { themedStyles } from "@/ui/theme";
import {
  OPTIONAL_KINDS,
  type OptionalKind,
  setListed,
  useLeftOut,
} from "./listed";

const LABELS: Record<OptionalKind, string> = {
  friendPr: "Friends' PRs",
  yourPr: "Your PRs",
  month: "Your month",
};

/** What the list has besides what others do for you, and what buzzes your phones. */
export function KindsButton() {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const leftOut = useLeftOut();
  return (
    <>
      <IconButton
        icon="tune"
        label="Choose your notifications"
        onPress={() => setOpen(true)}
      />
      <BottomSheet
        visible={open}
        onClose={() => setOpen(false)}
        style={styles.sheet}
      >
        <SheetScroll contentContainerStyle={styles.groups}>
          <Field name="Keep in the list">
            <Rows>
              {OPTIONAL_KINDS.map((kind) => (
                <SwitchRow
                  key={kind}
                  title={LABELS[kind]}
                  accessibilityLabel={`${LABELS[kind]} in the list`}
                  value={!leftOut.has(kind)}
                  onValueChange={(on) => setListed(kind, on)}
                />
              ))}
            </Rows>
          </Field>
          {/* Last, since it can change height when the server answers. */}
          <PushSwitches />
        </SheetScroll>
      </BottomSheet>
    </>
  );
}

const useStyles = themedStyles(() => ({
  sheet: { maxHeight: "85%" },
  groups: { gap: 24 },
}));
