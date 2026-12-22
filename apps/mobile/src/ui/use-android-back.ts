import { useNavigation } from "expo-router";
import { useEffect } from "react";
import { BackHandler, Platform } from "react-native";

/** Takes over Android's back while this screen is in front. Null leaves it alone. */
export function useAndroidBack(onBack: (() => void) | null) {
  const navigation = useNavigation();
  useEffect(() => {
    // react-native-web's BackHandler logs an error when used.
    if (Platform.OS !== "android" || !onBack) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!navigation.isFocused()) return false;
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [navigation, onBack]);
}
