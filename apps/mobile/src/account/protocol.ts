import { MIN_SERVER_PROTOCOL_VERSION, PROTOCOL_VERSION } from "@lite/core";

interface VersionedReply {
  status: number;
  json: unknown;
}

/**
 * Sends a request at `version`. If the server refuses that version and names
 * one this app can speak, sends it once more at that one. The server refuses
 * before it does anything, so sending twice is safe.
 */
export async function sendVersioned<T extends VersionedReply>(
  version: number,
  send: (version: number) => Promise<T | undefined>,
): Promise<T | undefined> {
  const reply = await send(version);
  const next = reply && versionToRetry(reply, version);
  return next === undefined ? reply : send(next);
}

function versionToRetry(
  reply: VersionedReply,
  sent: number,
): number | undefined {
  if (reply.status === 426)
    return sent < PROTOCOL_VERSION ? PROTOCOL_VERSION : undefined;
  const body = reply.json as
    | { error?: unknown; protocolVersion?: unknown }
    | null
    | undefined;
  const server = body?.protocolVersion;
  return body?.error === "protocol_too_new" &&
    typeof server === "number" &&
    server >= MIN_SERVER_PROTOCOL_VERSION &&
    server < sent
    ? server
    : undefined;
}
