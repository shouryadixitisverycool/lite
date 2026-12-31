import { RestPresets } from "@/workout/rest-bar";
import { SetSheet } from "../../menus/set-menu";
import { Slots } from "../../menus/slots";
import Screen from "../../screens/workout";

const SLOTS = { SetMenu: SetSheet, RestNow: RestPresets };

export default function Version() {
  return (
    <Slots value={SLOTS}>
      <Screen />
    </Slots>
  );
}
