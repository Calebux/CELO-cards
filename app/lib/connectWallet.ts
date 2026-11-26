import { connect, getAccount, type Config, type Connector } from "@wagmi/core";

// Session recovery and sign-in buttons share this operation across mounts.
const pending = new WeakMap<Config, Map<string, Promise<void>>>();

function waitForConnection(config: Config): Promise<void> {
  if (config.state.status !== "connecting" && config.state.status !== "reconnecting") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error("Your wallet connection is still loading. Please wait a moment and try again."));
    }, 25_000);
    const unsubscribe = config.subscribe(state => state.status, status => {
      if (status === "connecting" || status === "reconnecting") return;
      clearTimeout(timeout); unsubscribe(); resolve();
    });
  });
}

function isConnected(config: Config, connector: Connector) {
  const account = getAccount(config);
  return account.status === "connected" && !!account.address && account.connector?.uid === connector.uid;
}

function clearStaleConnection(config: Config, connector: Connector) {
  // Repair wagmi's cached marker, never log out the provider or delete its
  // credentials. Leave other wallets and any active restoration untouched.
  config.setState(state => {
    if (state.current !== connector.uid || state.status === "connecting" || state.status === "reconnecting") return state;
    const connection = state.connections.get(connector.uid);
    if (state.status === "connected" && connection?.accounts[0]) return state;
    const connections = new Map(state.connections);
    connections.delete(connector.uid);
    return { ...state, connections, current: null, status: "disconnected" };
  });
}

export function connectWallet(config: Config, connector: Connector, chainId: number, options: { resume?: boolean } = {}): Promise<void> {
  let connections = pending.get(config);
  if (!connections) { connections = new Map(); pending.set(config, connections); }
  const existing = connections.get(connector.uid);
  if (existing) return existing;

  const attempt = (async () => {
    await waitForConnection(config);
    const account = getAccount(config);
    if (options.resume && account.status === "connected" && account.address) return;
    if (isConnected(config, connector)) return;
    clearStaleConnection(config, connector);
    try {
      await connect(config, { connector, chainId });
    } catch (error) {
      // Wagmi's own reconnect can finish between our check and connect call.
      // Only accept this outcome when the requested wallet is actually attached.
      if (error instanceof Error && error.name === "ConnectorAlreadyConnectedError") {
        await waitForConnection(config);
        if (isConnected(config, connector)) return;
        clearStaleConnection(config, connector);
        // One bounded retry, using the provider to obtain the actual account.
        await connect(config, { connector, chainId });
      } else throw error;
    }
    if (!isConnected(config, connector)) {
      clearStaleConnection(config, connector);
      throw new Error("Your wallet did not return an account. Please try signing in again.");
    }
  })();
  connections.set(connector.uid, attempt);
  const clear = () => { if (connections.get(connector.uid) === attempt) connections.delete(connector.uid); };
  void attempt.then(clear, clear);
  return attempt;
}
