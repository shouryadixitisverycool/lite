import { useRouter } from "expo-router";
import { Gone } from "@/crew/gone";

/** A link to a page lite doesn't have. */
export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <Gone
      title="Nobody here"
      action="Back to your crew"
      onBack={() => router.replace("/")}
    />
  );
}
