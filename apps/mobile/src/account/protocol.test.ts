import { MIN_SERVER_PROTOCOL_VERSION, PROTOCOL_VERSION } from "@lite/core";
import { describe, expect, it } from "vitest";
import { sendVersioned } from "./protocol";

const OLDER = PROTOCOL_VERSION - 1;
const okReply = { status: 200, json: { ok: true } };
const tooNew = (protocolVersion?: number) => ({
  status: 400,
  json: { error: "protocol_too_new", protocolVersion },
});
const tooOld = { status: 426, json: { error: "protocol_too_old" } };

async function run(
  first: number,
  ...replies: ({ status: number; json: unknown } | undefined)[]
) {
  const sent: number[] = [];
  const reply = await sendVersioned(first, async (v) => {
    sent.push(v);
    return replies[sent.length - 1];
  });
  return { sent, reply };
}

describe("sendVersioned", () => {
  it("sends once when the server takes the version, or can't be reached", async () => {
    expect(await run(PROTOCOL_VERSION, okReply)).toEqual({
      sent: [PROTOCOL_VERSION],
      reply: okReply,
    });
    expect((await run(PROTOCOL_VERSION, undefined)).sent).toHaveLength(1);
  });

  it("retries once at the version of an older server", async () => {
    expect(await run(PROTOCOL_VERSION, tooNew(OLDER), okReply)).toEqual({
      sent: [PROTOCOL_VERSION, OLDER],
      reply: okReply,
    });
    expect(
      (await run(PROTOCOL_VERSION, tooNew(OLDER), tooNew(OLDER))).sent,
    ).toHaveLength(2);
  });

  it("retries a refused lower version at the app's own", async () => {
    expect((await run(OLDER, tooOld, okReply)).sent).toEqual([
      OLDER,
      PROTOCOL_VERSION,
    ]);
  });

  it("gives up on servers below the floor, unnamed versions and a too old app", async () => {
    const floor = MIN_SERVER_PROTOCOL_VERSION;
    for (const reply of [tooNew(floor - 1), tooNew(), tooOld])
      expect((await run(PROTOCOL_VERSION, reply)).sent).toHaveLength(1);
  });
});
