import { afterEach, describe, expect, it, vi } from "vitest";

const getDocumentAsync = vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  return vi.fn();
});

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: (...args: unknown[]) => getDocumentAsync(...args),
}));

import { pickCsv } from "./pick-csv";

describe("pickCsv", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    getDocumentAsync.mockReset();
    globalThis.fetch = originalFetch;
  });

  it("reads the picked cache file URI with fetch", async () => {
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [{ name: "workouts.csv", uri: "file:///cache/abc.csv" }],
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () => "title,reps\nPush,8\n",
    }));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const result = await pickCsv();

    expect(fetchMock).toHaveBeenCalledWith("file:///cache/abc.csv");
    expect(result).toEqual({
      kind: "picked",
      name: "workouts.csv",
      text: "title,reps\nPush,8\n",
    });
  });

  it("returns an error when fetch responds with a non-ok status", async () => {
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [{ name: "missing.csv", uri: "file:///cache/missing.csv" }],
    });
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 404,
      text: async () => "File not found",
    })) as unknown as typeof globalThis.fetch;

    const result = await pickCsv();

    expect(result).toEqual({
      kind: "error",
      message: "Couldn't read missing.csv.",
    });
  });

  it("returns canceled when the user dismisses the picker", async () => {
    getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickCsv()).toEqual({ kind: "canceled" });
  });
});
