import { type Href, Redirect, useLocalSearchParams } from "expo-router";

/** The crew is the friends screen. Old links and notifications still land. */
export default function FriendsRedirect() {
  const { added } = useLocalSearchParams<{ added?: string }>();
  return (
    <Redirect
      href={(added ? { pathname: "/", params: { added } } : "/") as Href}
    />
  );
}
