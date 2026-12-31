import { RestPresets } from "@/workout/rest-bar";
import { SetCard } from "../../menus/set-menu";
import { Slots } from "../../menus/slots";
import Screen from "../../screens/routine-edit";

const SLOTS = { SetMenu: SetCard, RestNow: RestPresets };

export default function Version() {
  return (
    <Slots value={SLOTS}>
      <Screen />
    </Slots>
  );
}
