import { useState } from "react";
import { Chips, PushChoices } from "@/settings/notifications-section";
import { BottomSheet, SheetScroll } from "@/ui/bottom-sheet";
import { Chip } from "@/ui/chip";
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

/** What buzzes your phones, and what the list has besides what others do for you. */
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
          <PushChoices />
          <Chips title="Also in the list on this phone">
            {OPTIONAL_KINDS.map((kind) => (
              <Chip
                key={kind}
                toggle
                label={LABELS[kind]}
                accessibilityLabel={`${LABELS[kind]} in the list`}
                selected={!leftOut.has(kind)}
                onPress={() => setListed(kind, leftOut.has(kind))}
              />
            ))}
          </Chips>
        </SheetScroll>
      </BottomSheet>
    </>
  );
}

const useStyles = themedStyles(() => ({
  sheet: { maxHeight: "88%" },
  groups: { gap: 20 },
}));
