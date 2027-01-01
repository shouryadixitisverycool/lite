import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { useEffect } from "react";
import type { Scene } from "./engine";
import { forgetStills, holdStills, usePicture } from "./stills";
import type { Studio } from "./studio";
import { useRoom } from "./use-room";

const mockDrawn: string[] = [];
const mockLog: string[] = [];
jest.mock("./body", () => ({ loadBodyBinary: async () => {} }));
jest.mock("../iron/pack", () => ({ loadIron: async () => {} }));
jest.mock("./engine", () => ({
  StageEngine: class {
    scene: Scene | null = null;
    attach() {}
    detach() {}
    resize() {}
    warm() {}
    reset() {}
    step() {}
    setScene(scene: Scene) {
      this.scene = scene;
    }
    paint() {
      mockDrawn.push(String(this.scene?.subject));
    }
  },
}));
/** How long a studio takes to get ready. */
let mockSlow = 0;
jest.mock("./studio", () => ({
  openStudio: async (px: number): Promise<Studio> => {
    mockLog.push(`open ${px}`);
    return {
      gl: {
        clearColor() {},
        depthMask() {},
        clear() {},
      } as unknown as WebGL2RenderingContext,
      ready: () => new Promise((r) => setTimeout(r, mockSlow)),
      begin() {},
      develop: async () => "file:///picture.png",
      close: async () => {
        await new Promise((r) => setTimeout(r, 50));
        mockLog.push(`closed ${px}`);
      },
    };
  },
}));

function Picture({
  of,
  px = 64,
  onUri,
}: {
  of: string;
  px?: number;
  onUri?: (uri: string | null) => void;
}) {
  const { uri } = usePicture(
    of,
    useRoom(),
    () => ({ subject: of, figures: [] }) as unknown as Scene,
    px,
  );
  useEffect(() => onUri?.(uri), [uri, onUri]);
  return null;
}

const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  jest.useFakeTimers();
  forgetStills();
  mockDrawn.length = 0;
  mockLog.length = 0;
  mockSlow = 0;
});
afterEach(() => {
  forgetStills();
  jest.useRealTimers();
});

it("draws a picture once, for everyone who shows it", async () => {
  const onUri = jest.fn();
  await render(
    <>
      <Picture of="jun" onUri={onUri} />
      <Picture of="jun" />
    </>,
  );
  await pass(1000);
  expect(mockDrawn).toEqual(["jun"]);
  expect(onUri).toHaveBeenLastCalledWith("file:///picture.png");
});

it("draws none while you scroll, also when you start as it gets ready", async () => {
  mockSlow = 300;
  await render(<Picture of="jun" />);
  await pass(500);
  for (let i = 0; i < 10; i++) {
    holdStills();
    await pass(100);
  }
  expect(mockDrawn).toEqual([]);
  await pass(1000);
  expect(mockDrawn).toEqual(["jun"]);
});

it("skips one that's gone before its turn, and draws it once it's back", async () => {
  const all = (list: string[]) => (
    <>
      {list.map((of) => (
        <Picture key={of} of={of} />
      ))}
    </>
  );
  const { rerender } = await render(all(["jun", "mira", "ines"]));
  await rerender(all(["jun", "ines"]));
  await pass(2000);
  expect(mockDrawn).toEqual(["jun", "ines"]);
  await rerender(all(["jun", "mira", "ines"]));
  await pass(2000);
  expect(mockDrawn).toEqual(["jun", "ines", "mira"]);
});

it("draws none for one that goes while the studio gets ready", async () => {
  mockSlow = 300;
  const { rerender } = await render(<Picture of="jun" />);
  await pass(500);
  await rerender(<Picture of="mira" />);
  await pass(2000);
  expect(mockDrawn).toEqual(["mira"]);
});

it("gives one size's memory back before it opens another", async () => {
  await render(
    <>
      <Picture of="jun" />
      <Picture of="mira" px={640} />
    </>,
  );
  await pass(3000);
  expect(mockDrawn).toEqual(["jun", "mira"]);
  expect(mockLog).toEqual(["open 64", "closed 64", "open 640", "closed 640"]);
});
