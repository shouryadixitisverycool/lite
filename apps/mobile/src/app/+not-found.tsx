import { Stack, useRouter } from "expo-router";
import { MessagePage } from "@/ui/message-page";

/** A link to a screen that doesn't exist, like a mistyped lite:// link. */
export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <>
      <Stack.Screen options={{ title: "" }} />
      <MessagePage
        title="This link doesn't work"
        text="It may be incomplete or mistyped."
        button="Go to Home"
        onPress={() => router.dismissTo("/")}
      />
    </>
  );
}
