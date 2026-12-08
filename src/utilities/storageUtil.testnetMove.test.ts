import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BlockchainDataType } from "@/configuration/qrlBlockchainConfig";

/**
 * The move to the 512-bit test network (chain 3151910). Builds up to 1.4.7
 * stored the built-in entry of the previous network (chain 3151909); on
 * read that entry becomes the current built-in testnet. The storage area
 * itself keeps its name, so accounts and keystores open unchanged.
 */

const { localStore } = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
  return { localStore: store };
});

vi.mock("webextension-polyfill", () => {
  const area = (store: Record<string, unknown>) => ({
    get: (key: string | null) =>
      Promise.resolve(
        key === null ? { ...store } : key in store ? { [key]: store[key] } : {},
      ),
    set: (data: Record<string, unknown>) => {
      Object.assign(store, data);
      return Promise.resolve();
    },
    remove: (key: string | string[]) => {
      for (const item of Array.isArray(key) ? key : [key])
        Reflect.deleteProperty(store, item);
      return Promise.resolve();
    },
  });
  const session: Record<string, unknown> = {};
  return {
    __esModule: true,
    default: { storage: { local: area(localStore), session: area(session) } },
  };
});

import StorageUtil from "@/utilities/storageUtil";
import { ACCOUNT } from "@/utilities/__mocks__/storageFixtures";
import {
  DEFAULT_BLOCKCHAIN,
  QRL_BLOCKCHAINS,
} from "@/configuration/qrlBlockchainConfig";
import {
  LEGACY_V3_CHAIN_ID,
  V3_CHAIN_ID,
  V3_RPC_URL,
  V3_STORAGE_PREFIX,
} from "@/configuration/releaseProfile";

const BLOCKCHAINS_KEY = `${V3_STORAGE_PREFIX}BLOCKCHAINS`;
const PREVIOUS_RPC = "https://qrlwallet.com/api/qrl-rpc/testnet";

const currentTestnet = (): BlockchainDataType => {
  const chain = QRL_BLOCKCHAINS.find((entry) => entry.chainId === V3_CHAIN_ID);
  if (chain === undefined) throw new Error("no built-in testnet");
  return chain;
};

// The built-in entry as 1.4.7 stored it.
const previousBuiltin = (): BlockchainDataType => ({
  ...currentTestnet(),
  chainId: LEGACY_V3_CHAIN_ID,
  chainName: "QRL v3 Private",
  rpcUrls: [PREVIOUS_RPC],
  defaultRpcUrl: PREVIOUS_RPC,
});

const customChain = (chainId: string): BlockchainDataType => ({
  chainId,
  chainName: "My node",
  rpcUrls: ["https://node.example"],
  blockExplorerUrls: [],
  nativeCurrency: { name: "Quanta", symbol: "Quanta", decimals: 18 },
  iconUrls: [],
  defaultRpcUrl: "https://node.example",
  defaultBlockExplorerUrl: "",
  defaultIconUrl: "",
  defaultWsRpcUrl: "",
  isTestnet: true,
  isCustomChain: true,
});

const store = (chains: BlockchainDataType[], active?: string) => {
  localStore[BLOCKCHAINS_KEY] = structuredClone({
    ALL_BLOCKCHAINS: chains,
    ...(active === undefined ? {} : { ACTIVE_BLOCKCHAIN: active }),
  });
};

const chainIds = (chains: Array<{ chainId: string }>) =>
  chains.map((chain) => chain.chainId);

describe("move to the 512-bit test network", () => {
  beforeEach(() => {
    for (const key of Object.keys(localStore))
      Reflect.deleteProperty(localStore, key);
  });

  it("makes the current testnet the default network", () => {
    expect(DEFAULT_BLOCKCHAIN.chainId).toBe(V3_CHAIN_ID);
    expect(DEFAULT_BLOCKCHAIN.defaultRpcUrl).toBe(V3_RPC_URL);
  });

  it("replaces the previous network's built-in entry with the current one", async () => {
    store([previousBuiltin(), customChain("0x1")]);

    const chains = await StorageUtil.getAllBlockChains();

    expect(chainIds(chains)).toEqual([V3_CHAIN_ID, "0x1"]);
    expect(chains[0]).toMatchObject({
      chainId: V3_CHAIN_ID,
      chainName: "Testnet v3",
      defaultRpcUrl: V3_RPC_URL,
      rpcUrls: [V3_RPC_URL],
      isCustomChain: false,
    });
  });

  it("drops the previous entry when the current one is already stored", async () => {
    store([previousBuiltin(), currentTestnet()]);

    const chains = await StorageUtil.getAllBlockChains();

    expect(chainIds(chains)).toEqual([V3_CHAIN_ID]);
  });

  it("puts the built-in entry in place of a custom record of the current chain", async () => {
    // A dApp could add chain 3151910 to 1.4.7, before it was built in.
    store(
      [previousBuiltin(), customChain(V3_CHAIN_ID), customChain("0x1")],
      V3_CHAIN_ID,
    );

    const chains = await StorageUtil.getAllBlockChains();
    const active = await StorageUtil.getActiveBlockChain();

    expect(chainIds(chains)).toEqual([V3_CHAIN_ID, "0x1"]);
    expect(chains[0]).toMatchObject({
      defaultRpcUrl: V3_RPC_URL,
      isCustomChain: false,
    });
    expect(active).toMatchObject({
      chainId: V3_CHAIN_ID,
      defaultRpcUrl: V3_RPC_URL,
      isCustomChain: false,
    });
  });

  it("keeps a custom chain that uses the previous chain id", async () => {
    const custom = customChain(LEGACY_V3_CHAIN_ID);
    store([currentTestnet(), custom]);

    const chains = await StorageUtil.getAllBlockChains();

    expect(chainIds(chains)).toEqual([V3_CHAIN_ID, LEGACY_V3_CHAIN_ID]);
    expect(chains[1]).toMatchObject({
      isCustomChain: true,
      defaultRpcUrl: "https://node.example",
    });
  });

  it("resolves a stored active previous network to the current testnet", async () => {
    store([previousBuiltin()], LEGACY_V3_CHAIN_ID);

    const active = await StorageUtil.getActiveBlockChain();

    expect(active.chainId).toBe(V3_CHAIN_ID);
    expect(active.defaultRpcUrl).toBe(V3_RPC_URL);
  });

  describe("chain grants of a connected site", () => {
    const ORIGIN = "https://dapp.example";

    // A site record as 1.4.7 stored it.
    const storeSite = (
      blockchains: BlockchainDataType[],
      chainCaveat: string[] = [],
    ) => {
      localStore[`${V3_STORAGE_PREFIX}DAPPS`] = structuredClone({
        ALL_DAPPS: {
          [ORIGIN]: {
            urlOrigin: ORIGIN,
            accounts: [ACCOUNT],
            blockchains,
            permissions: [
              {
                invoker: ORIGIN,
                parentCapability: "qrl_chains",
                caveats: [
                  { type: "restrictNetworkSwitching", value: chainCaveat },
                ],
              },
            ],
          },
        },
      });
    };

    const withChainCaveat = (value: string[]): unknown[] => [
      expect.objectContaining({
        parentCapability: "qrl_chains",
        caveats: [{ type: "restrictNetworkSwitching", value }],
      }),
    ];

    it("carries a grant for the previous network over to the current testnet", async () => {
      storeSite([previousBuiltin(), customChain("0x1")]);

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID, "0x1"]);
      expect(site?.blockchains[0]).toMatchObject({
        defaultRpcUrl: V3_RPC_URL,
        isCustomChain: false,
      });
    });

    it("keeps one grant for the current chain when a dApp also added it as a custom chain", async () => {
      storeSite([previousBuiltin(), customChain(V3_CHAIN_ID)]);

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID]);
      expect(site?.blockchains[0]).toMatchObject({ isCustomChain: false });
    });

    it("drops the grant for the previous network when the site holds the current one", async () => {
      storeSite([currentTestnet(), previousBuiltin()]);

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID]);
    });

    it("names the current testnet once in the site's chain caveat", async () => {
      storeSite(
        [previousBuiltin(), customChain("0x1")],
        [LEGACY_V3_CHAIN_ID, "0x1", V3_CHAIN_ID],
      );

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(site?.permissions).toEqual(withChainCaveat([V3_CHAIN_ID, "0x1"]));
    });

    it("leaves a custom grant with the previous chain id as it is", async () => {
      storeSite([customChain(LEGACY_V3_CHAIN_ID)], [LEGACY_V3_CHAIN_ID]);

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([LEGACY_V3_CHAIN_ID]);
      expect(site?.permissions).toEqual(withChainCaveat([LEGACY_V3_CHAIN_ID]));
    });

    it("removes a carried-over grant with the current testnet", async () => {
      storeSite(
        [previousBuiltin(), customChain("0x1")],
        [LEGACY_V3_CHAIN_ID, "0x1"],
      );

      await StorageUtil.removeDAppChain(ORIGIN, V3_CHAIN_ID);
      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual(["0x1"]);
      expect(site?.permissions).toEqual(withChainCaveat(["0x1"]));
    });
  });
});
