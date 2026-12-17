import { describe, expect, it, vi } from "vitest";
import type { Session, SignInResult } from "@/account/client";
import { createAccountSubmit, type LocalSave } from "./account-submit";

const session: Session = {
  serverUrl: "https://lite.example.com",
  user: {
    id: "00000000-0000-4000-8000-000000000001",
    username: "sam",
    createdAt: "2026-12-17T00:00:00Z",
  },
  deviceId: "00000000-0000-4000-8000-000000000002",
  token: "t",
};

const details = "https://lite.example.com sam";

describe("creating an account", () => {
  it("retries only the local save after the server registered the account", async () => {
    const register = vi.fn(
      async (): Promise<SignInResult> => ({ ok: true, session }),
    );
    const saves: LocalSave[] = [
      { ok: false, message: "Couldn't save the sign-in on this phone." },
      { ok: true },
    ];
    const saveLocally = vi.fn(async () => saves.shift() as LocalSave);
    const submit = createAccountSubmit(saveLocally);

    expect(await submit(true, details, register)).toEqual({
      ok: false,
      message: "Couldn't save the sign-in on this phone.",
    });
    expect(await submit(true, details, register)).toEqual({
      ok: true,
      session,
      created: true,
    });
    expect(register).toHaveBeenCalledTimes(1);
    expect(saveLocally).toHaveBeenLastCalledWith(session, true);
  });

  it("registers again when the server or username changed", async () => {
    const register = vi.fn(
      async (): Promise<SignInResult> => ({ ok: true, session }),
    );
    const saveLocally = vi
      .fn<() => Promise<LocalSave>>()
      .mockResolvedValueOnce({ ok: false, message: "Try again." })
      .mockResolvedValueOnce({ ok: true });
    const submit = createAccountSubmit(saveLocally);

    await submit(true, details, register);
    await submit(true, "https://lite.example.com alex", register);
    expect(register).toHaveBeenCalledTimes(2);
  });
});
