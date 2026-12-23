import { expect, it } from "@jest/globals";
import { render } from "@testing-library/react-native";
import { castCrew } from "@/stage/people";
import { COLD, heatForExercise } from "./heat";
import { Head, MiniBody } from "./mini";

const ids = ["a", "b", "c", "d", "e", "f", "g"];
const crew = [...castCrew("a", ids).values()];
const row = heatForExercise({
  primaryMuscles: ["lats"],
  secondaryMuscles: ["biceps"],
});

it("draws everyone, worked or not", async () => {
  for (const person of crew) {
    const cold = await render(<MiniBody person={person} heat={COLD} />);
    const plain = JSON.stringify(cold.toJSON()).length;
    await cold.rerender(<MiniBody person={person} heat={row} crop />);
    expect(JSON.stringify(cold.toJSON()).length).toBeGreaterThan(plain);
    await cold.rerender(<Head person={person} />);
    expect(cold.toJSON()).not.toBeNull();
  }
});
