import { useNavigation } from "expo-router";
import { useEffect, useRef } from "react";
import { BackHandler } from "react-native";

/** Android's back, while this screen is in front. Return true when it's been dealt with. */
export function useBack(onBack: () => boolean): void {
  const navigation = useNavigation();
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () =>
      navigation.isFocused() ? latest.current() : false,
    );
    return () => sub.remove();
  }, [navigation]);
}
