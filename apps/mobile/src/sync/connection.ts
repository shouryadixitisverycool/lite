import type {
  LiveClientStatus,
  SyncBlockState,
  SyncEngineEvent,
  SyncFailure,
} from "@lite/core";

/** How long a state has to last before the app says it, so a short drop shows nothing. */
export const CONNECTION_MS = {
  offline: 2_000,
  connecting: 3_000,
  /** Before the app says what's wrong: no answer, address not found, errors. */
  trouble: 10_000,
  /** Changes still on the phone although sync seems fine. */
  waiting: 10_000,
  /** What shows stays at least this long, so it can't blink. */
  least: 1_000,
  /** "Everything is synced", after something else showed. */
  back: 2_000,
  /** Once the network or the socket is back, what shows stays this long while the first sync runs. */
  regained: 3_000,
  /** With the live socket gone this long, a sync finds out whether the server is there. */
  probe: 1_500,
  /** Away for less than this, the app goes on from what it knew. */
  away: 30_000,
};

export type ConnectionId =
  | "connecting"
  | "offline"
  | "notfound"
  | "silent"
  | "error"
  | "local"
  | "appold"
  | "serverold"
  | "refused"
  | "rejected"
  | "waiting"
  | "back";

export interface ConnectionState {
  id: ConnectionId;
  /** Whether the phone has a network. Null when this build can't tell. */
  network: boolean | null;
  /** Changes on their way to the server. */
  waiting: number;
  /** Changes the server refused. */
  refused: number;
}

export interface Connection {
  /** Null while there is nothing to say. The same object until something changes. */
  get(): ConnectionState | null;
  subscribe(listener: () => void): () => void;
}

/** Nothing to say, ever, like in the web preview. */
export const alwaysConnected: Connection = {
  get: () => null,
  subscribe: () => () => {},
};

export interface ConnectionCounts {
  waiting: number;
  refused: number;
}

const BLOCKS: Record<SyncBlockState["kind"], ConnectionId | null> = {
  // The app goes back to Sign in.
  unauthorized: null,
  protocol_too_old: "appold",
  protocol_too_new: "serverold",
  client_error: "refused",
};
/** Needs someone to do something, so it shows at once. */
const AT_ONCE: ReadonlySet<ConnectionId> = new Set([
  "appold",
  "serverold",
  "refused",
]);
/** What a later success should be announced after. */
const QUIET: ReadonlySet<ConnectionId> = new Set(["back", "rejected"]);

/**
 * Turns what sync, the live socket and the phone's network say into the one
 * thing worth telling the person (docs/sync-protocol.md, "What the app says").
 * It only listens: nothing here stops a sync. `probe` runs one, and `lookUp`
 * says whether the server's name leads to an address, or null if that isn't known.
 */
export function trackConnection(options: {
  probe: () => void;
  lookUp: () => Promise<boolean | null>;
}) {
  const T = CONNECTION_MS;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let foreground = true;
  let awaySince: number | null = null;

  let network: boolean | null = null;
  let networkLostAt: number | null = null;
  /** Keeps the line from going blank, or to a new guess, while the first sync after trouble runs. */
  let regainedAt: number | null = null;
  let socketUp = false;
  let probeAt: number | null = null;
  /** Since when it's unknown whether the server can be reached. Null while it can. */
  let doubtSince: number | null = Date.now();
  let cycleSince: number | null = null;
  let failure: SyncFailure | null = null;
  let addressMissing = false;
  let lookups = 0;
  let block: SyncBlockState | null = null;
  /** After "Try again" on a refusal, until the server answers. */
  let retryingUntil: number | null = null;
  let counts: ConnectionCounts = { waiting: 0, refused: 0 };
  let waitingSince: number | null = null;

  let shown: ConnectionState | null = null;
  let shownAt = 0;
  /** Trouble showed since the last "Everything is synced". */
  let troubled = false;
  let synced = false;

  /** What to show now, and when to look again if nothing else happens. */
  const decide = (now: number): [ConnectionId | null, number] => {
    let next = Number.POSITIVE_INFINITY;
    /** Whether `since` is `ms` ago. If not, asks for another look then. */
    const past = (since: number, ms: number) => {
      if (now >= since + ms) return true;
      next = Math.min(next, since + ms);
      return false;
    };
    const was = shown?.id ?? null;
    const pick = (): ConnectionId | null => {
      if (block) return BLOCKS[block.kind];
      if (networkLostAt !== null && past(networkLostAt, T.offline))
        return "offline";
      if (
        regainedAt !== null &&
        was !== null &&
        !QUIET.has(was) &&
        was !== "waiting" &&
        !(synced && counts.waiting === 0) &&
        !past(regainedAt, T.regained)
      )
        return was;
      if (retryingUntil !== null && !past(retryingUntil, 0)) return "refused";
      if (doubtSince !== null) {
        const inTrouble = was !== null && !QUIET.has(was);
        // An answer with an error is certain, so it needn't wait once something shows.
        if (failure?.kind === "server_error" && inTrouble) return "error";
        if (past(doubtSince, T.trouble)) {
          if (failure?.kind === "server_error") return "error";
          if (failure?.kind === "local") return "local";
          return addressMissing ? "notfound" : "silent";
        }
        // The next thing to say may be seconds away. Don't blink in between.
        if (past(doubtSince, T.connecting) || inTrouble) return "connecting";
        return null;
      }
      if (counts.refused > 0) return "rejected";
      if (waitingSince !== null && past(waitingSince, T.waiting))
        return "waiting";
      if (synced && counts.waiting === 0) {
        if (was === "back") return past(shownAt, T.back) ? null : "back";
        if (troubled) return "back";
      }
      return null;
    };
    return [pick(), next];
  };

  const update = () => {
    clearTimeout(timer);
    if (stopped || !foreground) return;
    const now = Date.now();
    if (probeAt !== null && now >= probeAt) {
      probeAt = null;
      options.probe();
      // The probe's own events can have updated everything already.
      clearTimeout(timer);
    }
    let [id, next] = decide(now);
    const was = shown?.id ?? null;
    if (id !== was && was !== null && !(id && AT_ONCE.has(id)))
      if (now < shownAt + T.least) {
        id = was;
        next = Math.min(next, shownAt + T.least);
      }
    if (id !== was) {
      shownAt = now;
      if (id === "back") next = Math.min(next, now + T.back);
    }
    if (id === "back") troubled = false;
    else if (id !== null && !QUIET.has(id)) troubled = true;
    if (probeAt !== null) next = Math.min(next, probeAt);
    const same =
      id === was &&
      (shown === null ||
        (shown.network === network &&
          shown.waiting === counts.waiting &&
          shown.refused === counts.refused));
    if (!same) shown = id && { id, network, ...counts };
    if (next !== Number.POSITIVE_INFINITY)
      timer = setTimeout(update, Math.max(0, next - now));
    if (!same) for (const listener of listeners) listener();
  };

  const forgetFailure = () => {
    failure = null;
    addressMissing = false;
    lookups++;
  };
  const trust = () => {
    doubtSince = null;
    if (waitingSince !== null) waitingSince = Date.now();
    // It was reached, so whatever the phone says about its network, it isn't cut off.
    networkLostAt = regainedAt = null;
    forgetFailure();
  };
  const doubt = (since = Date.now()) => {
    doubtSince ??= since;
    synced = false;
    // The server answered without a network before, and now it doesn't.
    if (network === false) networkLostAt ??= Date.now();
  };
  const checkAddress = () => {
    const mine = ++lookups;
    void options.lookUp().then(
      (found) => {
        if (stopped || mine !== lookups) return;
        addressMissing = found === false;
        update();
      },
      () => {},
    );
  };

  const connection: Connection = {
    get: () => shown,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    connection,
    onSyncEvent(e: SyncEngineEvent) {
      if (e.type === "cycle_started") {
        cycleSince = Date.now();
        return;
      }
      if (e.type === "pull_progress") trust();
      else if (e.type === "cycle_succeeded") {
        trust();
        synced = true;
        retryingUntil = null;
        // The count of what's left comes right after.
        regainedAt = Date.now();
      } else if (e.type === "cycle_backoff") {
        retryingUntil = null;
        doubt(cycleSince ?? undefined);
        failure = e.failure;
        if (e.failure.kind === "unreachable") checkAddress();
        else {
          addressMissing = false;
          lookups++;
        }
      } else if (e.type === "blocked") {
        block = e.block;
        retryingUntil = null;
        trust();
        synced = false;
      } else if (e.type === "unblocked") {
        if (block?.kind === "client_error")
          retryingUntil = Date.now() + T.trouble;
        block = null;
        doubt();
      } else return;
      update();
    },
    onSocketStatus(status: LiveClientStatus) {
      const up = status === "connected";
      if (up === socketUp) return;
      socketUp = up;
      if (!foreground) return;
      if (up) {
        probeAt = null;
        networkLostAt = null;
        regainedAt = Date.now();
        // A server that answers sync with errors can still take the socket.
        if (failure?.kind !== "server_error" && failure?.kind !== "local") {
          doubtSince = null;
          forgetFailure();
        }
      } else if (!block) {
        doubt();
        probeAt = Date.now() + T.probe;
      }
      update();
    },
    onNetwork(has: boolean | null) {
      if (has === network) return;
      const now = Date.now();
      if (has === false) {
        networkLostAt = now;
        regainedAt = null;
      } else if (network === false) {
        networkLostAt = null;
        regainedAt = now;
        // What failed without a network says nothing about the server.
        if (doubtSince !== null) {
          doubtSince = now;
          forgetFailure();
        }
      }
      network = has;
      update();
    },
    onCounts(next: ConnectionCounts) {
      counts = next;
      if (next.waiting === 0) waitingSince = null;
      else waitingSince ??= Date.now();
      update();
    },
    /** Call before the socket closes or opens for it. */
    setForeground(active: boolean) {
      if (active === foreground) return;
      foreground = active;
      const now = Date.now();
      if (!active) {
        awaySince = now;
        clearTimeout(timer);
        return;
      }
      probeAt = null;
      const gone = now - (awaySince ?? now);
      if (gone < 0 || gone >= T.away) {
        doubtSince = null;
        forgetFailure();
        regainedAt = retryingUntil = null;
        if (networkLostAt !== null) networkLostAt = now;
        troubled = false;
        if (waitingSince !== null) waitingSince = now;
        if (shown && !block) {
          shown = null;
          for (const listener of listeners) listener();
        }
      }
      if (!block) doubt();
      update();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    /** Starts the clock. */
    start: update,
  };
}
