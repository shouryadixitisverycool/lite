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
  | "full"
  | "unsaved"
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
  /** When this last became news, on `performance.now()`: it began, or someone pulled to refresh in vain. */
  since: number;
  /** When someone last pulled to refresh in vain during this trouble, or null. */
  askedAt: number | null;
}

export interface Connection {
  /** Null while there is nothing to say. The same object until something changes. */
  get(): ConnectionState | null;
  subscribe(listener: () => void): () => void;
  /** The phone's clock when sync last worked, or null if it hasn't since lite opened. */
  syncedAt(): number | null;
}

/** Nothing to say, ever, like in the web preview. */
export const alwaysConnected: Connection = {
  get: () => null,
  subscribe: () => () => {},
  syncedAt: () => null,
};

export interface ConnectionCounts {
  waiting: number;
  refused: number;
  /** Changes kept back until the server is updated. Nothing to do about them, but not synced either. */
  held: number;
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
  "full",
  "unsaved",
]);
/** What a later success should be announced after. */
const QUIET: ReadonlySet<ConnectionId> = new Set(["back", "rejected"]);
/** Shows while the server can be reached, so a new drop still gets its full wait. */
const REACHED: ReadonlySet<ConnectionId> = new Set([...QUIET, "waiting"]);

/** Doesn't jump when someone sets the phone's clock. */
const now = () => performance.now();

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
  let doubtSince: number | null = now();
  let cycleSince: number | null = null;
  /** Since when the app itself keeps failing. The server answers each time, so that says nothing. */
  let localSince: number | null = null;
  /** The phone couldn't save in a sync, and none has worked since. */
  let storage: "full" | "broken" | null = null;
  /** The phone got a network or changed it, and no sync has started on it yet. */
  let moved = false;
  let failure: SyncFailure | null = null;
  let addressMissing = false;
  let lookups = 0;
  let block: SyncBlockState | null = null;
  /** What a block said, kept after it lifts until the server answers. */
  let lifted: { id: ConnectionId; until: number } | null = null;
  let counts: ConnectionCounts = { waiting: 0, refused: 0, held: 0 };
  let waitingSince: number | null = null;

  let shown: ConnectionState | null = null;
  let shownAt = 0;
  /** Trouble showed since the last "Everything is synced". */
  let troubled = false;
  let synced = false;
  let syncedAt: number | null = null;
  /** Someone pulled to refresh in vain, and the next update says why. */
  let asked = false;

  /** What to show now, and when to look again if nothing else happens. */
  const decide = (at: number): [ConnectionId | null, number] => {
    let next = Number.POSITIVE_INFINITY;
    /** Whether `since` is `ms` ago. If not, asks for another look then. */
    const past = (since: number, ms: number) => {
      if (at >= since + ms) return true;
      next = Math.min(next, since + ms);
      return false;
    };
    const was = shown?.id ?? null;
    const pick = (): ConnectionId | null => {
      // It wrote nothing, so what someone logs now may be lost. Nothing matters more.
      if (storage) return storage === "full" ? "full" : "unsaved";
      if (block) return BLOCKS[block.kind];
      if (networkLostAt !== null && past(networkLostAt, T.offline))
        return "offline";
      if (localSince !== null && past(localSince, T.trouble)) return "local";
      if (
        regainedAt !== null &&
        was !== null &&
        !QUIET.has(was) &&
        !(synced && counts.waiting === 0) &&
        !past(regainedAt, T.regained)
      )
        return was;
      if (lifted && !past(lifted.until, 0)) return lifted.id;
      if (doubtSince !== null) {
        const inTrouble = was !== null && !REACHED.has(was);
        // An answer with an error is certain, so it needn't wait once a reason shows.
        if (
          failure?.kind === "server_error" &&
          inTrouble &&
          was !== "connecting"
        )
          return "error";
        if (past(doubtSince, T.trouble)) {
          if (failure?.kind === "server_error") return "error";
          return addressMissing ? "notfound" : "silent";
        }
        // The next thing to say may be seconds away. Don't blink in between.
        if (past(doubtSince, T.connecting) || inTrouble) return "connecting";
        // A short drop changes nothing about these.
        if (counts.refused > 0) return "rejected";
        return was === "waiting" && counts.waiting > 0 ? was : null;
      }
      if (counts.refused > 0) return "rejected";
      if (waitingSince !== null && past(waitingSince, T.waiting))
        return "waiting";
      if (synced && counts.waiting === 0) {
        if (was === "back") return past(shownAt, T.back) ? null : "back";
        if (troubled && counts.held === 0) return "back";
      }
      return null;
    };
    return [pick(), next];
  };

  const update = () => {
    clearTimeout(timer);
    if (stopped || !foreground) return;
    const at = now();
    if (probeAt !== null && at >= probeAt) {
      probeAt = null;
      options.probe();
      // The probe's own events can have updated everything already.
      clearTimeout(timer);
    }
    let [id, next] = decide(at);
    const was = shown?.id ?? null;
    if (id !== was && was !== null && !(id && AT_ONCE.has(id)))
      if (at < shownAt + T.least) {
        id = was;
        next = Math.min(next, shownAt + T.least);
      }
    if (id !== was) {
      shownAt = at;
      if (id === "back") next = Math.min(next, at + T.back);
    }
    if (id !== null) troubled = !QUIET.has(id);
    // Nothing to announce with changes held, and not out of the blue later.
    else if (synced && counts.waiting === 0 && counts.held > 0)
      troubled = false;
    if (probeAt !== null) next = Math.min(next, probeAt);
    const { waiting, refused } = counts;
    // What stays a moment longer keeps its number, or it would say "0 changes".
    const done =
      (id === "waiting" && waiting === 0) ||
      (id === "rejected" && refused === 0);
    const again = asked && id !== null;
    asked = false;
    const same =
      id === was &&
      !again &&
      (shown === null ||
        done ||
        (shown.network === network &&
          shown.waiting === waiting &&
          shown.refused === refused));
    if (!same)
      shown = id && {
        id,
        network,
        waiting,
        refused,
        since: again || id !== was ? at : (shown?.since ?? at),
        askedAt: again ? at : (shown?.askedAt ?? null),
      };
    if (next !== Number.POSITIVE_INFINITY)
      timer = setTimeout(update, Math.max(0, next - at));
    if (!same) for (const listener of listeners) listener();
  };

  const forgetFailure = () => {
    failure = null;
    addressMissing = false;
    lookups++;
  };
  /** The server took or sent something. */
  const trust = () => {
    const at = now();
    if (doubtSince !== null || networkLostAt !== null) {
      // The rest of this sync can take a while. Until it's done, what shows stays.
      regainedAt = at;
      synced = false;
      resend();
    }
    // It answered, so a block that lifted is over.
    lifted = null;
    doubtSince = null;
    // It was reached, so whatever the phone says about its network, it isn't cut off.
    networkLostAt = null;
    // A failure later in this sync is a new one.
    if (cycleSince !== null) cycleSince = at;
    forgetFailure();
  };
  /** Changes get a new chance to go out. What already shows stays. */
  const resend = () => {
    if (waitingSince !== null && shown?.id !== "waiting") waitingSince = now();
  };
  /** The server was there just now, so a sync that hangs counts from here. */
  const heard = () => {
    if (cycleSince !== null) cycleSince = now();
  };
  const doubt = (since = now()) => {
    doubtSince ??= since;
    synced = false;
    // The server answered without a network before, and now it doesn't.
    if (network === false) networkLostAt ??= now();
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
    syncedAt: () => syncedAt,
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
        cycleSince = now();
        moved = false;
        return;
      }
      if (e.type === "push_progress" || e.type === "pull_progress") trust();
      else if (e.type === "cycle_succeeded") {
        trust();
        localSince = null;
        storage = null;
        synced = true;
        syncedAt = Date.now();
        // The count of what's left comes right after.
        regainedAt = now();
      } else if (e.type === "cycle_backoff") {
        lifted = null;
        // What hung on the network before this one says nothing about the server.
        if (moved && doubtSince !== null) doubtSince = now();
        failure = e.failure;
        // Only a sync that works shows that the phone can save again.
        if (failure.kind === "local") storage = failure.storage ?? storage;
        // The app's own trouble says nothing about the server.
        if (failure.kind === "local") {
          localSince ??= cycleSince ?? now();
          synced = false;
        } else {
          localSince = null;
          doubt(moved ? undefined : (cycleSince ?? undefined));
        }
        // Something answered, so the phone isn't cut off.
        if (failure.kind === "server_error" || failure.kind === "not_lite")
          networkLostAt = null;
        if (e.failure.kind === "unreachable") checkAddress();
        else {
          addressMissing = false;
          lookups++;
        }
      } else if (e.type === "blocked") {
        block = e.block;
        localSince = null;
        trust();
        synced = false;
      } else if (e.type === "unblocked") {
        const id = block && BLOCKS[block.kind];
        if (id) lifted = { id, until: now() + T.trouble };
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
        heard();
        probeAt = null;
        networkLostAt = null;
        regainedAt = now();
        // A server that answers sync with errors can still take the socket.
        if (failure?.kind !== "server_error") {
          if (doubtSince !== null) resend();
          doubtSince = null;
          forgetFailure();
        }
      } else if (!block) {
        doubt();
        probeAt = now() + T.probe;
      }
      update();
    },
    /** Someone pulled to refresh and it failed, so they hear why now and not after the usual wait. */
    onAsked() {
      const at = now();
      if (doubtSince !== null)
        doubtSince = Math.min(doubtSince, at - T.trouble);
      if (localSince !== null)
        localSince = Math.min(localSince, at - T.trouble);
      if (networkLostAt !== null)
        networkLostAt = Math.min(networkLostAt, at - T.offline);
      asked = true;
      update();
    },
    /** The live socket got something, so the server is there without a network too. */
    onAlive() {
      heard();
      if (networkLostAt === null) return;
      networkLostAt = null;
      regainedAt = now();
      update();
    },
    onNetwork(has: boolean | null) {
      const arrived = has === true && network !== null;
      if (has === network && !arrived) return;
      const at = now();
      if (arrived) moved = true;
      if (has === false) {
        networkLostAt = at;
        regainedAt = null;
      } else if (arrived || network === false) {
        networkLostAt = null;
        regainedAt = at;
        // What failed on the last network, or without one, says nothing about this one.
        if (doubtSince !== null) {
          doubtSince = at;
          forgetFailure();
        }
      }
      network = has;
      update();
    },
    onCounts(next: ConnectionCounts) {
      counts = next;
      if (next.waiting === 0) waitingSince = null;
      else waitingSince ??= now();
      update();
    },
    /** Call before the socket closes or opens for it. */
    setForeground(active: boolean) {
      if (active === foreground) return;
      foreground = active;
      const at = now();
      if (!active) {
        // The other clock can stand still while the phone sleeps.
        awaySince = Date.now();
        clearTimeout(timer);
        return;
      }
      probeAt = null;
      const gone = Date.now() - (awaySince ?? Date.now());
      heard();
      // Android can cut an app off from the network in the background, and lets go a moment after it's back.
      if (networkLostAt !== null && shown?.id !== "offline") networkLostAt = at;
      // Time away doesn't count against the server, unless trouble showed before.
      // Nothing was tried on a network that came while away.
      if (
        doubtSince !== null &&
        (moved || shown === null || REACHED.has(shown.id))
      )
        doubtSince = at;
      if (moved && regainedAt !== null) regainedAt = at;
      if (localSince !== null && shown?.id !== "local") localSince = at;
      if (gone < 0 || gone >= T.away) {
        doubtSince = localSince = null;
        forgetFailure();
        regainedAt = lifted = null;
        if (networkLostAt !== null) networkLostAt = at;
        troubled = false;
        if (waitingSince !== null) waitingSince = at;
        if (shown && !AT_ONCE.has(shown.id)) {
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
