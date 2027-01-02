import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class NetworkModule extends NativeModule<{
  onChange(e: { connected: boolean | null }): void;
}> {
  isConnected(): boolean | null;
  resolves(host: string): Promise<boolean | null>;
}

/** What the phone knows about its network. Null is "can't tell", which never counts as offline. */
export interface Network {
  /**
   * Whether the phone has a network, now and after each change. True again means
   * it moved to another network. Wi-Fi without internet counts, because a server
   * at home still answers there.
   */
  watch(onChange: (has: boolean | null) => void): () => void;
  /** Whether this host name leads to an address. False only when DNS says it doesn't exist. */
  lookUp(host: string): Promise<boolean | null>;
}

// The local module in modules/network. Only Android has it.
const native = requireOptionalNativeModule<NetworkModule>("LiteNetwork");

export const phoneNetwork: Network = {
  watch(onChange) {
    if (!native) return () => {};
    const sub = native.addListener("onChange", (e) => onChange(e.connected));
    const stop = () => sub.remove();
    try {
      onChange(native.isConnected());
      return stop;
    } catch {
      // It only decides words, so it mustn't keep the app from opening.
      onChange(null);
      return stop;
    }
  },
  lookUp: (host) => native?.resolves(host) ?? Promise.resolve(null),
};
