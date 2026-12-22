import { Icon } from "@/ui/icon";
import { useRoom } from "@/ui/kit";

/** By the feet of a body you can turn. */
export function TurnHint() {
  const room = useRoom();
  return <Icon name="turn" size={34} color={room.soft} />;
}
