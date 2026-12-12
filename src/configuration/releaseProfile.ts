import { isRecord } from "@/utilities/storageGuards";

/**
 * The QRL 2.0 test network the wallet talks to: the QRL Foundation's
 * "QRL v2.0 RC1 Testnet", chain 32382, live since 12 Dec 2026, with 64-byte
 * (Keccak-512) block and transaction hashes.
 */
export const V3_CHAIN_ID = "0x7e7e";
export const V3_GENESIS_HASH =
  "0x880e3f8219e3973925460db9301c8a7c5a749ba112bf53d2cf147753d9a95aab5b9daea6da1e87e9d55ec622db2e98bf71b6728e1b8a65585d7a59b93785b1e7";
export const V3_RPC_URL = "https://qrlwallet.com/api/qrl-rpc/rc1";
/**
 * The test networks earlier builds used, oldest first. Kept only so stored
 * chain lists, site grants and history entries can be moved on read.
 * - 0x301825: chain 3151909 with 32-byte hashes, builds up to 1.4.7.
 * - 0x301826: chain 3151910 with 64-byte hashes, build 1.4.8.
 */
export const RETIRED_V3_CHAIN_IDS: readonly string[] = ["0x301825", "0x301826"];
/** True when `chainId` is one of the retired test networks, in any case. */
export const isRetiredV3ChainId = (chainId: unknown): boolean =>
  typeof chainId === "string" &&
  RETIRED_V3_CHAIN_IDS.includes(chainId.toLowerCase());
/**
 * Fixed name of the storage area every v3 build keeps its wallet in. It was
 * built from the first v3 network's chain id and genesis hash and stays that
 * exact string, so accounts, keystores, contacts and settings saved by
 * earlier builds open unchanged on the current network. Records that belong
 * to one chain (tokens, NFT collections, transaction values) carry their
 * chain id inside the area.
 */
export const V3_STORAGE_PREFIX =
  "v3:0x301825:0xd15407991193e6c23b733dc6bf9c628deaff8f9b6e252aa0d60030952b3e3ea4:";
/**
 * The QNS registry on the test network, the same one qrlwallet.com resolves
 * .qrl names with. The RC1 Testnet holds it at the address the 512-bit
 * network used, with identical code.
 */
export const V3_QNS_REGISTRY =
  "Q71D5194EaaBF33e753b9F5ae7375C9c77F063Ed0CB2908De65D0ba00354da0bf40403Eb0247A536760625Ca6AB9bBB58B875A72c8DCdB67FEDA2266580D05405";

/** The block explorer for the v3 testnet. */
export const V3_EXPLORER = "https://shorscan.com";
/**
 * The explorer values earlier builds stored on the built-in testnet. Stored
 * lists are rewritten from these exact values on read.
 */
export const LEGACY_V3_EXPLORERS: readonly string[] = [
  "https://zondscan.com",
  "https://v3.zondscan.com",
];

export const MAINNET_RPC_URL = "https://qrlwallet.com/api/qrl-rpc/mainnet";

/**
 * The identity a network is pinned to. A network counts as pinned only
 * when it carries both its chain ID and its genesis hash; the type makes a
 * half-filled pin a compile error, so the build fails on one.
 */
export type NetworkPin =
  | {
      chainId: string;
      genesisHash: string;
      rpcUrl: string;
      explorer: string | null;
    }
  | {
      chainId: null;
      genesisHash: null;
      rpcUrl: string;
      explorer: string | null;
    };

export type PinnedNetwork = Extract<NetworkPin, { chainId: string }>;

export const V3_TESTNET: PinnedNetwork = {
  chainId: V3_CHAIN_ID,
  genesisHash: V3_GENESIS_HASH,
  rpcUrl: V3_RPC_URL,
  explorer: V3_EXPLORER,
};

/**
 * QRL 2.0 mainnet, dormant until its identity is known. While chainId and
 * genesisHash are null the wallet lists no mainnet chain, signs nothing
 * for one and shows no fiat values anywhere. Launch day fills in both
 * values (lower-case hex, same formats as the v3 pins) and, once a mainnet
 * explorer exists, its origin.
 */
export const MAINNET: NetworkPin = {
  chainId: null,
  genesisHash: null,
  rpcUrl: MAINNET_RPC_URL,
  explorer: null,
};

const CHAIN_ID_FORMAT = /^0x[1-9a-f][0-9a-f]*$/;
const GENESIS_HASH_FORMAT = /^0x[0-9a-f]{128}$/;

/**
 * Throws when a mainnet pin is malformed or reuses the testnet identity.
 * Comparisons elsewhere lower-case what the node reports and match it
 * against these constants, so the pins themselves must be lower-case.
 */
export const validateMainnetPin = (pin: NetworkPin): void => {
  if (pin.chainId === null) return;
  if (!CHAIN_ID_FORMAT.test(pin.chainId)) {
    throw new Error("The mainnet chain ID must be lower-case 0x hex.");
  }
  if (!GENESIS_HASH_FORMAT.test(pin.genesisHash)) {
    throw new Error(
      "The mainnet genesis hash must be 64 lower-case hex bytes.",
    );
  }
  if (pin.chainId === V3_CHAIN_ID || pin.genesisHash === V3_GENESIS_HASH) {
    throw new Error("The mainnet identity must differ from the v3 testnet.");
  }
  if (pin.explorer !== null && !pin.explorer.startsWith("https://")) {
    throw new Error("The mainnet explorer must be an https origin.");
  }
};

// Every surface imports this module, so a bad pin stops the extension from
// loading at all, before any network call.
validateMainnetPin(MAINNET);

type IdentityMessages = { unavailable: string; mismatch: string };

const V3_MESSAGES: IdentityMessages = {
  unavailable: "The v3 network is unavailable.",
  mismatch: "The RPC does not match the pinned RC1 Testnet network.",
};

const MAINNET_MESSAGES: IdentityMessages = {
  unavailable: "The QRL mainnet is unavailable.",
  mismatch: "The RPC does not match the pinned QRL mainnet.",
};

const assertNetworkIdentity = async (
  rpcUrl: string,
  expected: PinnedNetwork,
  messages: IdentityMessages,
): Promise<void> => {
  const rpc = async (method: string, params: unknown[]): Promise<unknown> => {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(messages.unavailable);
    const payload: unknown = await response.json();
    if (!isRecord(payload) || payload.error) {
      throw new Error(messages.unavailable);
    }
    return payload.result;
  };
  const [chainId, genesis] = await Promise.all([
    rpc("qrl_chainId", []),
    rpc("qrl_getBlockByNumber", ["0x0", false]),
  ]);
  if (
    typeof chainId !== "string" ||
    chainId.toLowerCase() !== expected.chainId ||
    !isRecord(genesis) ||
    typeof genesis.hash !== "string" ||
    genesis.hash.toLowerCase() !== expected.genesisHash
  ) {
    throw new Error(messages.mismatch);
  }
};

export const assertV3Network = async (rpcUrl: string): Promise<void> => {
  await assertNetworkIdentity(rpcUrl, V3_TESTNET, V3_MESSAGES);
};

/**
 * Checks that the node behind `rpcUrl` reports the mainnet identity in
 * `pin`. Fails closed: an unpinned mainnet throws before any request.
 */
export const assertMainnetNetwork = async (
  rpcUrl: string,
  pin: NetworkPin = MAINNET,
): Promise<void> => {
  if (pin.chainId === null) {
    throw new Error("The QRL mainnet is not pinned in this build.");
  }
  await assertNetworkIdentity(rpcUrl, pin, MAINNET_MESSAGES);
};
