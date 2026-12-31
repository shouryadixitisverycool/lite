import { RestCard } from "../../menus/rest-menus";
import { SetCard } from "../../menus/set-menu";
import { Slots } from "../../menus/slots";
import Screen from "../../screens/workout";

const SLOTS = { SetMenu: SetCard, RestNow: RestCard };

export default function Version() {
  return (
    <Slots value={SLOTS}>
      <Screen />
    </Slots>
  );
}
