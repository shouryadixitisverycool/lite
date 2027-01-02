import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class NetworkModule extends NativeModule<{
  onChange(e: { connected: boolean }): void;
}> {
  isConnected(): boolean;
  resolves(host: string): Promise<boolean>;
}

/** What the phone knows about its network. Null is "can't tell", which never counts as offline. */
export interface Network {
  /**
   * Whether the phone has a network, now and after each change. Wi-Fi without
   * internet counts, because a server at home still answers there.
   */
  watch(onChange: (has: boolean | null) => void): () => void;
  /** Whether this host name leads to an address. */
  lookUp(host: string): Promise<boolean | null>;
}

// The local module in modules/network. Only Android has it.
const native = requireOptionalNativeModule<NetworkModule>("LiteNetwork");

export const phoneNetwork: Network = {
  watch(onChange) {
    if (!native) return () => {};
    const sub = native.addListener("onChange", (e) => onChange(e.connected));
    onChange(native.isConnected());
    return () => sub.remove();
  },
  lookUp: (host) => native?.resolves(host) ?? Promise.resolve(null),
};
