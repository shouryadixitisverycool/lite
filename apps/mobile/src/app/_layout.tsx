import { Stack } from "expo-router";
import { AppStoreProvider } from "@/data/app-store";

export default function RootLayout() {
  return (
    <AppStoreProvider>
      <Stack />
    </AppStoreProvider>
  );
}
