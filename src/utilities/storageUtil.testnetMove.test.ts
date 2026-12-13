import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BlockchainDataType } from "@/configuration/qrlBlockchainConfig";

/**
 * The moves between test networks. Builds up to 1.4.7 stored the built-in
 * entry of chain 3151909, build 1.4.8 the one of chain 3151910 (512-bit
 * hashes); on read either entry becomes the current built-in testnet, the
 * RC1 Testnet (chain 32382). The storage area itself keeps its name, so
 * accounts and keystores open unchanged.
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

// The real LockManager pulls in the @theqrl/web3 crypto graph; the
// authorization precheck only needs an unlocked wallet.
vi.mock("@/scripts/lockManager/lockManager", () => ({
  __esModule: true,
  default: {
    isLocked: () => Promise.resolve({ isLocked: false, hasPasswordSet: true }),
  },
}));

import StorageUtil from "@/utilities/storageUtil";
import { ACCOUNT } from "@/utilities/__mocks__/storageFixtures";
import { RESTRICTED_METHODS } from "@/scripts/constants/requestConstants";
import { checkAccountAndChainHaveBeenAuthorized } from "@/scripts/utils/restrictedMethodsMiddlewareUtils";
import {
  DEFAULT_BLOCKCHAIN,
  QRL_BLOCKCHAINS,
} from "@/configuration/qrlBlockchainConfig";
import {
  RETIRED_V3_CHAIN_IDS,
  V3_CHAIN_ID,
  V3_RPC_URL,
  V3_STORAGE_PREFIX,
} from "@/configuration/releaseProfile";

const BLOCKCHAINS_KEY = `${V3_STORAGE_PREFIX}BLOCKCHAINS`;

// The retired test networks, with their built-in entry as the last build
// that used each one stored it.
type RetiredNetwork = {
  chainId: string;
  build: string;
  chainName: string;
  rpc: string;
};
const NETWORK_3151909: RetiredNetwork = {
  chainId: "0x301825",
  build: "1.4.7",
  chainName: "QRL v3 Private",
  rpc: "https://qrlwallet.com/api/qrl-rpc/testnet",
};
const NETWORK_3151910: RetiredNetwork = {
  chainId: "0x301826",
  build: "1.4.8",
  chainName: "Testnet v3",
  rpc: "https://qrlwallet.com/api/qrl-rpc/testnet512",
};

const currentTestnet = (): BlockchainDataType => {
  const chain = QRL_BLOCKCHAINS.find((entry) => entry.chainId === V3_CHAIN_ID);
  if (chain === undefined) throw new Error("no built-in testnet");
  return chain;
};

const retiredBuiltin = (network: RetiredNetwork): BlockchainDataType => ({
  ...currentTestnet(),
  chainId: network.chainId,
  chainName: network.chainName,
  rpcUrls: [network.rpc],
  defaultRpcUrl: network.rpc,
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

const clearStore = () => {
  for (const key of Object.keys(localStore))
    Reflect.deleteProperty(localStore, key);
};

const ORIGIN = "https://dapp.example";

// A site record as an earlier build stored it.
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
            caveats: [{ type: "restrictNetworkSwitching", value: chainCaveat }],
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

describe("the current test network", () => {
  it("is the RC1 Testnet, the default network", () => {
    expect(V3_CHAIN_ID).toBe("0x7e7e");
    expect(DEFAULT_BLOCKCHAIN.chainId).toBe(V3_CHAIN_ID);
    expect(DEFAULT_BLOCKCHAIN.chainName).toBe("RC1 Testnet");
    expect(DEFAULT_BLOCKCHAIN.defaultRpcUrl).toBe(V3_RPC_URL);
  });

  it("lists both earlier test networks as retired, and only those", () => {
    expect(RETIRED_V3_CHAIN_IDS).toEqual(["0x301825", "0x301826"]);
    expect(RETIRED_V3_CHAIN_IDS).not.toContain(V3_CHAIN_ID);
  });
});

describe.each([NETWORK_3151909, NETWORK_3151910])(
  "move from chain $chainId (build $build) to the current test network",
  (network) => {
    const LEGACY_V3_CHAIN_ID = network.chainId;
    const previousBuiltin = () => retiredBuiltin(network);

    beforeEach(clearStore);

    it("replaces the previous network's built-in entry with the current one", async () => {
      store([previousBuiltin(), customChain("0x1")]);

      const chains = await StorageUtil.getAllBlockChains();

      expect(chainIds(chains)).toEqual([V3_CHAIN_ID, "0x1"]);
      expect(chains[0]).toMatchObject({
        chainId: V3_CHAIN_ID,
        chainName: "RC1 Testnet",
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
      // A dApp could add the current chain to an earlier build, before it was
      // built in.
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

        expect(site?.permissions).toEqual(
          withChainCaveat([V3_CHAIN_ID, "0x1"]),
        );
      });

      // A custom grant of chain 3151910 is a record a dApp added to 1.4.7,
      // which 1.4.8 authorized as its built-in network; it moves (see "a
      // chain 3151910 record a dApp added to 1.4.7" below).
      it.runIf(network === NETWORK_3151909)(
        "leaves a custom grant with the previous chain id as it is",
        async () => {
          storeSite([customChain(LEGACY_V3_CHAIN_ID)], [LEGACY_V3_CHAIN_ID]);

          const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

          expect(chainIds(site?.blockchains ?? [])).toEqual([
            LEGACY_V3_CHAIN_ID,
          ]);
          expect(site?.permissions).toEqual(
            withChainCaveat([LEGACY_V3_CHAIN_ID]),
          );
        },
      );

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
  },
);

describe("storage that holds both retired test networks", () => {
  beforeEach(clearStore);

  it("lists the current testnet once in place of both built-in entries", async () => {
    // 1.4.8 moved the 1.4.7 entry on read only, so a list it never wrote
    // back still holds that one; a later write could add the 1.4.8 entry.
    localStore[BLOCKCHAINS_KEY] = structuredClone({
      ALL_BLOCKCHAINS: [
        retiredBuiltin(NETWORK_3151909),
        customChain("0x1"),
        retiredBuiltin(NETWORK_3151910),
      ],
      ACTIVE_BLOCKCHAIN: NETWORK_3151910.chainId,
    });

    const chains = await StorageUtil.getAllBlockChains();
    const active = await StorageUtil.getActiveBlockChain();

    expect(chainIds(chains)).toEqual([V3_CHAIN_ID, "0x1"]);
    expect(chains[0]).toMatchObject({
      defaultRpcUrl: V3_RPC_URL,
      isCustomChain: false,
    });
    expect(active.chainId).toBe(V3_CHAIN_ID);
  });

  it("keeps a site connected and names the current testnet once in its caveat", async () => {
    storeSite(
      [retiredBuiltin(NETWORK_3151909), retiredBuiltin(NETWORK_3151910)],
      [NETWORK_3151909.chainId, NETWORK_3151910.chainId],
    );

    const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

    expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID]);
    expect(site?.permissions).toEqual(withChainCaveat([V3_CHAIN_ID]));
  });

  it("moves only the caveat ids of networks the site holds a built-in grant for", async () => {
    // The 1.4.8 network is built in here; the 1.4.7 chain id is the user's
    // own custom node and stays as it is.
    storeSite(
      [retiredBuiltin(NETWORK_3151910), customChain(NETWORK_3151909.chainId)],
      [NETWORK_3151910.chainId, NETWORK_3151909.chainId],
    );

    const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

    expect(chainIds(site?.blockchains ?? [])).toEqual([
      V3_CHAIN_ID,
      NETWORK_3151909.chainId,
    ]);
    expect(site?.permissions).toEqual(
      withChainCaveat([V3_CHAIN_ID, NETWORK_3151909.chainId]),
    );
  });

  it("removes both carried-over grants with the current testnet", async () => {
    storeSite(
      [
        retiredBuiltin(NETWORK_3151909),
        retiredBuiltin(NETWORK_3151910),
        customChain("0x1"),
      ],
      [NETWORK_3151909.chainId, NETWORK_3151910.chainId, "0x1"],
    );

    await StorageUtil.removeDAppChain(ORIGIN, V3_CHAIN_ID);
    const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

    expect(chainIds(site?.blockchains ?? [])).toEqual(["0x1"]);
    expect(site?.permissions).toEqual(withChainCaveat(["0x1"]));
  });

  describe("a chain 3151910 record a dApp added to 1.4.7", () => {
    // 1.4.7 had chain 3151909 built in; a dApp could add chain 3151910 as a
    // custom chain. 1.4.8 showed its own built-in entry in that record's
    // place on read but did not write the list back, so the record can still
    // be stored next to the 1.4.7 built-in entry.
    const added = () => customChain(NETWORK_3151910.chainId);

    it("gives way in the network list, and a stored active 3151910 resolves to the current testnet", async () => {
      localStore[BLOCKCHAINS_KEY] = structuredClone({
        ALL_BLOCKCHAINS: [
          retiredBuiltin(NETWORK_3151909),
          added(),
          customChain("0x1"),
        ],
        ACTIVE_BLOCKCHAIN: NETWORK_3151910.chainId,
      });

      const chains = await StorageUtil.getAllBlockChains();
      const active = await StorageUtil.getActiveBlockChain();

      expect(chainIds(chains)).toEqual([V3_CHAIN_ID, "0x1"]);
      expect(active).toMatchObject({
        chainId: V3_CHAIN_ID,
        defaultRpcUrl: V3_RPC_URL,
        isCustomChain: false,
      });
    });

    it("gives way in a site's grants, and the site's caveat names the current testnet once", async () => {
      storeSite(
        [retiredBuiltin(NETWORK_3151909), added(), customChain("0x1")],
        [NETWORK_3151909.chainId, NETWORK_3151910.chainId, "0x1"],
      );

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID, "0x1"]);
      expect(site?.permissions).toEqual(withChainCaveat([V3_CHAIN_ID, "0x1"]));
    });

    it("is removed with the current testnet", async () => {
      storeSite(
        [retiredBuiltin(NETWORK_3151909), added(), customChain("0x1")],
        [NETWORK_3151909.chainId, NETWORK_3151910.chainId, "0x1"],
      );

      await StorageUtil.removeDAppChain(ORIGIN, V3_CHAIN_ID);
      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual(["0x1"]);
      expect(site?.permissions).toEqual(withChainCaveat(["0x1"]));
    });

    it("keeps a site connected only on that record connected on the current testnet", async () => {
      // As 1.4.7 left it: the dApp added chain 3151910 and the site was
      // connected on that record alone. 1.4.8 authorized it by chain id as
      // its built-in network.
      localStore[BLOCKCHAINS_KEY] = structuredClone({
        ALL_BLOCKCHAINS: [retiredBuiltin(NETWORK_3151909), added()],
        ACTIVE_BLOCKCHAIN: NETWORK_3151910.chainId,
      });
      storeSite([added()], [NETWORK_3151910.chainId]);

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID]);
      expect(site?.blockchains[0]).toMatchObject({
        defaultRpcUrl: V3_RPC_URL,
        isCustomChain: false,
      });
      expect(site?.permissions).toEqual(withChainCaveat([V3_CHAIN_ID]));

      const authorization = await checkAccountAndChainHaveBeenAuthorized({
        method: RESTRICTED_METHODS.QRL_SEND_TRANSACTION,
        params: [{ from: ACCOUNT, chainId: V3_CHAIN_ID }],
        senderData: { url: `${ORIGIN}/page` },
      });
      expect(authorization).toMatchObject({
        canProceed: true,
        authorizedChainId: V3_CHAIN_ID,
      });

      await StorageUtil.removeDAppChain(ORIGIN, V3_CHAIN_ID);
      const removed = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(removed?.blockchains).toEqual([]);
      expect(removed?.permissions).toEqual(withChainCaveat([]));
      // The stored record itself is gone, along with its caveat id.
      expect(localStore[`${V3_STORAGE_PREFIX}DAPPS`]).toMatchObject({
        ALL_DAPPS: {
          [ORIGIN]: {
            blockchains: [],
            permissions: [{ caveats: [{ value: [] }] }],
          },
        },
      });
    });

    it("reads as one grant for the current testnet next to its built-in entry", async () => {
      storeSite(
        [currentTestnet(), added()],
        [V3_CHAIN_ID, NETWORK_3151910.chainId],
      );

      const site = await StorageUtil.getDAppsConnectedAccountsData(ORIGIN);

      expect(chainIds(site?.blockchains ?? [])).toEqual([V3_CHAIN_ID]);
      expect(site?.permissions).toEqual(withChainCaveat([V3_CHAIN_ID]));
    });
  });
});
