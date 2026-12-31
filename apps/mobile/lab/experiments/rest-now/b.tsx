import { RestNowSheet } from "../../menus/rest-menus";
import { SetCard } from "../../menus/set-menu";
import { Slots } from "../../menus/slots";
import Screen from "../../screens/workout";

const SLOTS = { SetMenu: SetCard, RestNow: RestNowSheet };

export default function Version() {
  return (
    <Slots value={SLOTS}>
      <Screen />
    </Slots>
  );
}
