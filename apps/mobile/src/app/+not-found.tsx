import { useRouter } from "expo-router";
import { Key } from "@/space/key";
import { Blank, Page } from "@/space/page";

/** A link to somewhere that isn't in the app. */
export default function NotFound() {
  const router = useRouter();
  return (
    <Page>
      <Blank glyph="link" text="Nothing here">
        <Key
          label="Today"
          size={64}
          style={{ width: 128 }}
          onPress={() => router.dismissTo("/")}
          a11y="Go to today"
        />
      </Blank>
    </Page>
  );
}
