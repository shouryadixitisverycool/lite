import { View } from "react-native";
import { PillButton, RoundButton } from "@/ui/pill-button";
import { Segmented } from "@/ui/segmented";
import { Pop, PopRow } from "./pop";

/** The running workout's card, without what a finished one can't do. */
export function FinishedMenu(props: {
  visible: boolean;
  isPrivate: boolean;
  onPrivate: (isPrivate: boolean) => void;
  /** Null when no set is logged, so there's nothing to save. */
  onSave: (() => void) | null;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { onClose, onSave } = props;
  return (
    <Pop visible={props.visible} onClose={onClose}>
      {onSave && (
        <PillButton
          label="Save as routine"
          icon="add"
          haptic="none"
          onPress={() => {
            onClose();
            onSave();
          }}
        />
      )}
      <PopRow>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Segmented
            label="Who can see this workout"
            value={props.isPrivate ? "me" : "friends"}
            onChange={(who) => props.onPrivate(who === "me")}
            options={[
              { value: "friends", label: "Friends see it" },
              { value: "me", label: "Only me", icon: "lock" },
            ]}
          />
        </View>
        <RoundButton
          icon="delete"
          label="Delete workout"
          onPress={() => {
            onClose();
            props.onDelete();
          }}
        />
      </PopRow>
    </Pop>
  );
}
