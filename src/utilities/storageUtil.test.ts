import {
  V3_CHAIN_ID,
  V3_QNS_REGISTRY,
  V3_STORAGE_PREFIX,
} from "@/configuration/releaseProfile";
const profileStorageKey = (key: string) => `${V3_STORAGE_PREFIX}${key}`;
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransactionHistoryEntry } from "@/types/transactionHistory";
import type { KeyStore } from "@theqrl/web3";
import { toChecksumAddress } from "@theqrl/wallet.js";
import type {
  ConnectedAccountsDataType,
  DAppRequestType,
} from "@/scripts/middlewares/middlewareTypes";
import { malformed } from "@/test-utils/malformed";
import {
  getStoredValue,
  isArrayOf,
  isContact,
} from "@/utilities/storageGuards";

// In-memory mock of browser.storage.local and browser.storage.session
const localStore: Record<string, unknown> = {};
const sessionStore: Record<string, unknown> = {};

const makeStorageArea = (store: Record<string, unknown>) => ({
  get: vi.fn((key: string | null) =>
    Promise.resolve(
      key === null ? { ...store } : key in store ? { [key]: store[key] } : {},
    ),
  ),
  set: vi.fn((data: Record<string, unknown>) => {
    Object.assign(store, data);
    return Promise.resolve();
  }),
  remove: vi.fn((key: string | string[]) => {
    for (const item of Array.isArray(key) ? key : [key])
      Reflect.deleteProperty(store, item);
    return Promise.resolve();
  }),
  clear: vi.fn(() => {
    for (const k of Object.keys(store)) Reflect.deleteProperty(store, k);
    return Promise.resolve();
  }),
});

const mockLocal = makeStorageArea(localStore);
const mockSession = makeStorageArea(sessionStore);

vi.mock("webextension-polyfill", () => ({
  __esModule: true,
  default: {
    storage: {
      local: mockLocal,
      session: mockSession,
    },
  },
}));

vi.mock("@/configuration/qrlBlockchainConfig", () => ({
  QRL_MAINNET_BLOCKCHAIN: null,
  LEGACY_TESTNET_RPC: "http://209.250.255.226:8545",
  QRL_TESTNET_RPC_PROXY: "https://qrlwallet.com/api/qrl-rpc/rc1",
  DEFAULT_BLOCKCHAIN: {
    chainId: "0x1",
    chainName: "Test Chain",
    rpcUrls: ["http://localhost:8545"],
    blockExplorerUrls: [""],
    nativeCurrency: { name: "Quanta", symbol: "Quanta", decimals: 18 },
    iconUrls: [],
    defaultRpcUrl: "https://rpc.example",
    defaultBlockExplorerUrl: "",
    defaultIconUrl: "",
    defaultWsRpcUrl: "",
    isTestnet: true,
    isCustomChain: false,
  },
  QRL_BLOCKCHAINS: [
    {
      chainId: "0x1",
      chainName: "Test Chain",
      rpcUrls: ["http://localhost:8545"],
      blockExplorerUrls: [""],
      nativeCurrency: { name: "Quanta", symbol: "Quanta", decimals: 18 },
      iconUrls: [],
      defaultRpcUrl: "https://rpc.example",
      defaultBlockExplorerUrl: "",
      defaultIconUrl: "",
      defaultWsRpcUrl: "",
      isTestnet: true,
      isCustomChain: false,
    },
  ],
}));

const clearStore = (store: Record<string, unknown>) => {
  for (const k of Object.keys(store)) Reflect.deleteProperty(store, k);
};

const ACCOUNT = toChecksumAddress(`Q${"a".repeat(128)}`);
const ACCOUNT_2 = toChecksumAddress(`Q${"b".repeat(128)}`);
const LEGACY_ACCOUNT = `Q${"c".repeat(40)}`;
const KEYSTORE = {
  id: "keystore-test",
  version: 1,
  address: ACCOUNT,
  crypto: {
    cipher: "aes-256-gcm",
    ciphertext: "00",
    cipherparams: { iv: "00".repeat(12) },
    kdf: "argon2id",
    kdfparams: { m: 262144, t: 8, p: 1, dklen: 32, salt: "00".repeat(32) },
  },
} satisfies KeyStore;
const WRONG_CHECKSUM_ACCOUNT = `${ACCOUNT.slice(0, 1)}${
  ACCOUNT[1] === ACCOUNT[1].toUpperCase()
    ? ACCOUNT[1].toLowerCase()
    : ACCOUNT[1].toUpperCase()
}${ACCOUNT.slice(2)}`;

const makeTxEntry = (
  overrides: Partial<TransactionHistoryEntry> = {},
): TransactionHistoryEntry => ({
  id: "0xtxhash1",
  from: ACCOUNT,
  to: ACCOUNT_2,
  amount: 2.5,
  tokenSymbol: "QRL",
  tokenName: "QRL",
  isQrc20Token: false,
  tokenContractAddress: "",
  tokenDecimals: 18,
  transactionHash: "0xtxhash1",
  blockNumber: "100",
  gasUsed: "21000",
  effectiveGasPrice: "1000000000",
  status: true,
  timestamp: 1700000000000,
  chainId: "0x1",
  ...overrides,
});

// A history entry as storage holds it from a version before the QRC-20
// rename: the flag under its earlier name only. Seeds use this form.
const makeStoredTxEntry = (
  overrides: Partial<TransactionHistoryEntry> = {},
) => {
  const { isQrc20Token, ...rest } = makeTxEntry(overrides);
  return { ...rest, isZrc20Token: isQrc20Token };
};

describe("StorageUtil", () => {
  let StorageUtil: typeof import("@/utilities/storageUtil").default;
  let LockState: typeof import("@/utilities/storageUtil").LockState;
  let KeystoreStorageCorruptError: typeof import("@/utilities/storageUtil").KeystoreStorageCorruptError;

  beforeEach(async () => {
    vi.clearAllMocks();
    clearStore(localStore);
    clearStore(sessionStore);
    const module = await import("@/utilities/storageUtil");
    StorageUtil = module.default;
    LockState = module.LockState;
    KeystoreStorageCorruptError = module.KeystoreStorageCorruptError;
  });

  // ── Keystores ──────────────────────────────────────────────

  describe("Keystores", () => {
    it("should store and retrieve keystores", async () => {
      const keystores = [KEYSTORE];
      await StorageUtil.setKeystores(keystores);
      const result = await StorageUtil.getKeystores();
      expect(result).toEqual(keystores);
    });

    it("should return empty array when no keystores stored", async () => {
      const result = await StorageUtil.getKeystores();
      expect(result).toEqual([]);
      expect(mockLocal.set).not.toHaveBeenCalled();
      expect(mockLocal.remove).not.toHaveBeenCalled();
    });

    it.each(["", "[]"])("reads %j as an empty list", async (stored) => {
      localStore[profileStorageKey("KEYSTORES")] = stored;

      expect(await StorageUtil.getKeystores()).toEqual([]);
      expect(localStore[profileStorageKey("KEYSTORES")]).toBe(stored);
      expect(mockLocal.set).not.toHaveBeenCalled();
      expect(mockLocal.remove).not.toHaveBeenCalled();
    });

    it.each(
      [
        "null",
        "{}",
        "[null]",
        "[{}]",
        "[[]]",
        "[1]",
        '["keystore"]',
        "false",
        "0",
        '""',
        "not JSON",
        " ",
        JSON.stringify([{ ...KEYSTORE, address: "Q123" }]),
        JSON.stringify([{ ...KEYSTORE, address: WRONG_CHECKSUM_ACCOUNT }]),
        JSON.stringify([{ ...KEYSTORE, address: 123 }]),
        JSON.stringify([{ address: ACCOUNT }]),
        ...[null, [], "crypto", 1].map((crypto) =>
          JSON.stringify([{ ...KEYSTORE, crypto }]),
        ),
        JSON.stringify([KEYSTORE, null]),
        null,
        false,
        0,
        {},
        [],
      ].map((stored) => ({ stored })),
    )(
      "rejects malformed storage $stored without writing",
      async ({ stored }) => {
        localStore[profileStorageKey("KEYSTORES")] = stored;
        const read = StorageUtil.getKeystores();

        await expect(read).rejects.toBeInstanceOf(KeystoreStorageCorruptError);
        await expect(read).rejects.toMatchObject({
          name: "KeystoreStorageCorruptError",
          message: "The wallet data in this browser could not be read.",
        });
        expect(localStore[profileStorageKey("KEYSTORES")]).toBe(stored);
        expect(mockLocal.set).not.toHaveBeenCalled();
        expect(mockLocal.remove).not.toHaveBeenCalled();
        expect(mockLocal.clear).not.toHaveBeenCalled();
        expect(mockSession.set).not.toHaveBeenCalled();
        expect(mockSession.remove).not.toHaveBeenCalled();
        expect(mockSession.clear).not.toHaveBeenCalled();
      },
    );

    it("leaves crypto parameter validation to decryption", async () => {
      const keystores = [
        { address: ACCOUNT, crypto: {} },
        { ...KEYSTORE, crypto: { kdf: "unknown", kdfparams: null } },
      ];
      const stored = JSON.stringify(keystores);
      localStore[profileStorageKey("KEYSTORES")] = stored;

      expect(await StorageUtil.getKeystores()).toEqual(keystores);
      expect(localStore[profileStorageKey("KEYSTORES")]).toBe(stored);
      expect(mockLocal.set).not.toHaveBeenCalled();
      expect(mockLocal.remove).not.toHaveBeenCalled();
    });

    it("should clear keystores", async () => {
      await StorageUtil.setKeystores([KEYSTORE]);
      await StorageUtil.clearKeystores();
      const result = await StorageUtil.getKeystores();
      expect(result).toEqual([]);
    });

    it("preserves legacy keystores for explicit seed-aware migration", async () => {
      const legacyKeystore = {
        ...KEYSTORE,
        id: "legacy",
        address: LEGACY_ACCOUNT,
        crypto: {
          ...KEYSTORE.crypto,
          kdfparams: { ...KEYSTORE.crypto.kdfparams, m: 4096, t: 2 },
        },
      };
      await StorageUtil.setKeystores([KEYSTORE, legacyKeystore]);
      vi.clearAllMocks();

      expect(await StorageUtil.getKeystores()).toEqual([
        KEYSTORE,
        legacyKeystore,
      ]);
      expect(mockLocal.set).not.toHaveBeenCalled();
      expect(mockLocal.remove).not.toHaveBeenCalled();
    });

    it("rejects malformed keystore addresses", async () => {
      await expect(
        StorageUtil.setKeystores([
          malformed<KeyStore>({ id: "bad", address: "Q123" }),
        ]),
      ).rejects.toThrow("invalid QRL address");
      expect(mockLocal.set).not.toHaveBeenCalled();
      expect(mockLocal.remove).not.toHaveBeenCalled();
    });

    it("stores a first account and its keystore in one write", async () => {
      await StorageUtil.setKeystoresWithActiveAccount(
        [KEYSTORE],
        ACCOUNT.toLowerCase(),
      );

      expect(mockLocal.set).toHaveBeenCalledTimes(1);
      expect(Object.keys(mockLocal.set.mock.calls[0][0]).sort()).toEqual(
        [profileStorageKey("ACCOUNTS"), profileStorageKey("KEYSTORES")].sort(),
      );
      await expect(StorageUtil.getKeystores()).resolves.toEqual([KEYSTORE]);
      await expect(StorageUtil.getAllAccounts()).resolves.toEqual([ACCOUNT]);
      await expect(StorageUtil.getActiveAccount()).resolves.toBe(ACCOUNT);
    });

    it("writes neither the account nor the keystore when the keystore is unreadable", async () => {
      await expect(
        StorageUtil.setKeystoresWithActiveAccount(
          [malformed<KeyStore>({ id: "bad", address: "Q123" })],
          ACCOUNT,
        ),
      ).rejects.toThrow("invalid QRL address");
      expect(mockLocal.set).not.toHaveBeenCalled();
    });
  });

  // ── Lock state timestamp ───────────────────────────────────

  describe("updateLockStateTimeStamp", () => {
    it("should store a timestamp for LOCKED state", async () => {
      const before = Date.now();
      await StorageUtil.updateLockStateTimeStamp(LockState.LOCKED);
      expect(mockLocal.set).toHaveBeenCalled();
      const storedTs =
        localStore[profileStorageKey("LOCK_MANAGER_LOCKED_TIMESTAMP")];
      expect(storedTs).toBeGreaterThanOrEqual(before);
      expect(storedTs).toBeLessThanOrEqual(Date.now());
    });

    it("should store a timestamp for UNLOCKED state", async () => {
      await StorageUtil.updateLockStateTimeStamp(LockState.UNLOCKED);
      expect(
        localStore[profileStorageKey("LOCK_MANAGER_UNLOCKED_TIMESTAMP")],
      ).toBeDefined();
    });
  });

  describe("getLockStateTimeStamp", () => {
    it("should return stored LOCKED timestamp", async () => {
      await StorageUtil.updateLockStateTimeStamp(LockState.LOCKED);
      const ts = await StorageUtil.getLockStateTimeStamp(LockState.LOCKED);
      expect(ts).toBeGreaterThan(0);
      expect(ts).toBe(
        localStore[profileStorageKey("LOCK_MANAGER_LOCKED_TIMESTAMP")],
      );
    });

    it("should return stored UNLOCKED timestamp", async () => {
      await StorageUtil.updateLockStateTimeStamp(LockState.UNLOCKED);
      const ts = await StorageUtil.getLockStateTimeStamp(LockState.UNLOCKED);
      expect(ts).toBeGreaterThan(0);
      expect(ts).toBe(
        localStore[profileStorageKey("LOCK_MANAGER_UNLOCKED_TIMESTAMP")],
      );
    });

    it("should return 0 when no timestamp exists", async () => {
      const ts = await StorageUtil.getLockStateTimeStamp(LockState.LOCKED);
      expect(ts).toBe(0);
    });

    it("should distinguish LOCKED and UNLOCKED timestamps", async () => {
      await StorageUtil.updateLockStateTimeStamp(LockState.UNLOCKED);
      const unlockedTs =
        localStore[profileStorageKey("LOCK_MANAGER_UNLOCKED_TIMESTAMP")];

      // Small delay to ensure different timestamp
      await new Promise((r) => setTimeout(r, 5));

      await StorageUtil.updateLockStateTimeStamp(LockState.LOCKED);
      const lockedTs =
        localStore[profileStorageKey("LOCK_MANAGER_LOCKED_TIMESTAMP")];

      const readLocked = await StorageUtil.getLockStateTimeStamp(
        LockState.LOCKED,
      );
      const readUnlocked = await StorageUtil.getLockStateTimeStamp(
        LockState.UNLOCKED,
      );

      expect(readLocked).toBe(lockedTs);
      expect(readUnlocked).toBe(unlockedTs);
      expect(readLocked).toBeGreaterThanOrEqual(readUnlocked);
    });
  });

  // ── Accounts ───────────────────────────────────────────────

  describe("Accounts", () => {
    it("should store and retrieve all accounts", async () => {
      await StorageUtil.setAllAccounts([ACCOUNT, ACCOUNT_2]);
      const result = await StorageUtil.getAllAccounts();
      expect(result).toEqual([ACCOUNT, ACCOUNT_2]);
    });

    it("should return empty array when no accounts stored", async () => {
      const result = await StorageUtil.getAllAccounts();
      expect(result).toEqual([]);
    });

    it("should store and retrieve active account", async () => {
      await StorageUtil.setActiveAccount(ACCOUNT);
      const result = await StorageUtil.getActiveAccount();
      expect(result).toBe(ACCOUNT);
    });

    it("should return empty string when no active account", async () => {
      const result = await StorageUtil.getActiveAccount();
      expect(result).toBe("");
    });

    it("should clear active account when called with undefined", async () => {
      await StorageUtil.setActiveAccount(ACCOUNT);
      await StorageUtil.setActiveAccount(undefined);
      const result = await StorageUtil.getActiveAccount();
      expect(result).toBe("");
    });

    it("should clear active account", async () => {
      await StorageUtil.setActiveAccount(ACCOUNT);
      await StorageUtil.clearActiveAccount();
      const result = await StorageUtil.getActiveAccount();
      expect(result).toBe("");
    });

    it("should preserve all accounts when setting active account", async () => {
      await StorageUtil.setAllAccounts([ACCOUNT, ACCOUNT_2]);
      await StorageUtil.setActiveAccount(ACCOUNT);
      const allAccounts = await StorageUtil.getAllAccounts();
      expect(allAccounts).toEqual([ACCOUNT, ACCOUNT_2]);
    });

    it("canonicalizes QIP-55 accounts before persistence", async () => {
      await StorageUtil.setAllAccounts([ACCOUNT.toLowerCase()]);

      expect(await StorageUtil.getStoredAccounts()).toEqual([ACCOUNT]);
    });

    it("rejects legacy accounts on new writes", async () => {
      await expect(
        StorageUtil.setAllAccounts([LEGACY_ACCOUNT]),
      ).rejects.toThrow("128 hexadecimal characters");
    });

    it("hides legacy accounts from live flows without deleting raw storage", async () => {
      localStore[profileStorageKey("ACCOUNTS")] = {
        ALL_ACCOUNTS: [LEGACY_ACCOUNT, ACCOUNT],
      };

      expect(await StorageUtil.getAllAccounts()).toEqual([ACCOUNT]);
      expect(await StorageUtil.getStoredAccounts()).toEqual([
        LEGACY_ACCOUNT,
        ACCOUNT,
      ]);
      expect(localStore[profileStorageKey("ACCOUNTS")]).toEqual({
        ALL_ACCOUNTS: [LEGACY_ACCOUNT, ACCOUNT],
      });
    });
  });

  // ── Blockchains ────────────────────────────────────────────

  describe("Blockchains", () => {
    const chain1 = {
      chainId: "0x1",
      chainName: "Chain 1",
      rpcUrls: ["http://localhost:8545"],
      blockExplorerUrls: [""],
      nativeCurrency: { name: "Quanta", symbol: "Quanta", decimals: 18 },
      iconUrls: [],
      defaultRpcUrl: "https://rpc.example",
      defaultBlockExplorerUrl: "",
      defaultIconUrl: "",
      defaultWsRpcUrl: "",
      isTestnet: true,
      isCustomChain: false,
    };
    const chain2 = {
      chainId: "0x2",
      chainName: "Chain 2",
      rpcUrls: ["http://localhost:8546"],
      blockExplorerUrls: [""],
      nativeCurrency: { name: "Quanta", symbol: "Quanta", decimals: 18 },
      iconUrls: [],
      defaultRpcUrl: "https://rpc.example",
      defaultBlockExplorerUrl: "",
      defaultIconUrl: "",
      defaultWsRpcUrl: "",
      isTestnet: true,
      isCustomChain: false,
    };

    it("should store and retrieve all blockchains", async () => {
      await StorageUtil.setAllBlockChains([chain1, chain2]);
      const result = await StorageUtil.getAllBlockChains();
      expect(result).toEqual([chain1, chain2]);
    });

    it("should migrate the stored builtin QRL symbol to Quanta on read", async () => {
      const staleBuiltin = {
        ...chain1,
        isCustomChain: false,
        nativeCurrency: { name: "QRL", symbol: "QRL", decimals: 18 },
      };
      const customWithQrlSymbol = {
        ...chain2,
        isCustomChain: true,
        nativeCurrency: { name: "QRL", symbol: "QRL", decimals: 18 },
      };
      await StorageUtil.setAllBlockChains([staleBuiltin, customWithQrlSymbol]);
      const result = await StorageUtil.getAllBlockChains();
      expect(result[0].nativeCurrency).toEqual({
        name: "Quanta",
        symbol: "Quanta",
        decimals: 18,
      });
      // Custom chains keep whatever symbol the user or dApp provided.
      expect(result[1].nativeCurrency).toEqual({
        name: "QRL",
        symbol: "QRL",
        decimals: 18,
      });
    });

    it("fills the v3 QNS registry on a stored built-in testnet that lacks one", async () => {
      const v3Builtin = {
        ...chain1,
        chainId: V3_CHAIN_ID,
        isCustomChain: false,
      };
      const ownRegistry = toChecksumAddress(`Q${"a".repeat(128)}`);
      const customV3 = {
        ...chain2,
        chainId: "0x3",
        isCustomChain: true,
      };
      await StorageUtil.setAllBlockChains([v3Builtin, customV3]);
      let result = await StorageUtil.getAllBlockChains();
      expect(result[0].qrnsRegistryAddress).toBe(V3_QNS_REGISTRY);
      // Custom chains keep their own registry setting.
      expect(result[1].qrnsRegistryAddress).toBeUndefined();

      // A registry already stored on the built-in chain stays as it is.
      await StorageUtil.setAllBlockChains([
        { ...v3Builtin, qrnsRegistryAddress: ownRegistry },
      ]);
      result = await StorageUtil.getAllBlockChains();
      expect(result[0].qrnsRegistryAddress).toBe(ownRegistry);
    });

    it("moves the stored built-in testnet explorer from zondscan.com to shorscan.com", async () => {
      const staleBuiltin = {
        ...chain1,
        chainId: V3_CHAIN_ID,
        isCustomChain: false,
        blockExplorerUrls: ["https://zondscan.com"],
        defaultBlockExplorerUrl: "https://zondscan.com",
      };
      const customOnSameHost = {
        ...chain2,
        chainId: "0x3",
        isCustomChain: true,
        blockExplorerUrls: ["https://zondscan.com"],
        defaultBlockExplorerUrl: "https://zondscan.com",
      };
      await StorageUtil.setAllBlockChains([staleBuiltin, customOnSameHost]);
      let result = await StorageUtil.getAllBlockChains();
      expect(result[0].blockExplorerUrls).toEqual(["https://shorscan.com"]);
      expect(result[0].defaultBlockExplorerUrl).toBe("https://shorscan.com");
      // Custom chains keep the explorer the user or dApp provided.
      expect(result[1].blockExplorerUrls).toEqual(["https://zondscan.com"]);
      expect(result[1].defaultBlockExplorerUrl).toBe("https://zondscan.com");

      // A user-edited explorer on the built-in chain stays as it is.
      await StorageUtil.setAllBlockChains([
        {
          ...staleBuiltin,
          blockExplorerUrls: ["https://explorer.example"],
          defaultBlockExplorerUrl: "https://explorer.example",
        },
      ]);
      result = await StorageUtil.getAllBlockChains();
      expect(result[0].blockExplorerUrls).toEqual(["https://explorer.example"]);
      expect(result[0].defaultBlockExplorerUrl).toBe(
        "https://explorer.example",
      );
    });

    describe("legacy explorer rewrite guards", () => {
      const legacy = {
        blockExplorerUrls: ["https://zondscan.com"],
        defaultBlockExplorerUrl: "https://zondscan.com",
      };
      const read = async (chain: object) => {
        await StorageUtil.setAllBlockChains([{ ...chain1, ...chain }]);
        return (await StorageUtil.getAllBlockChains())[0];
      };

      it("keeps a custom chain on the testnet chain id", async () => {
        const result = await read({
          ...legacy,
          chainId: V3_CHAIN_ID,
          isCustomChain: true,
        });
        expect(result.blockExplorerUrls).toEqual(["https://zondscan.com"]);
        expect(result.defaultBlockExplorerUrl).toBe("https://zondscan.com");
      });

      it("keeps a built-in chain on another chain id", async () => {
        const result = await read({
          ...legacy,
          chainId: "0x5",
          isCustomChain: false,
        });
        expect(result.blockExplorerUrls).toEqual(["https://zondscan.com"]);
        expect(result.defaultBlockExplorerUrl).toBe("https://zondscan.com");
      });

      it("rewrites the legacy entry of a two-URL list and the default follows", async () => {
        const result = await read({
          chainId: V3_CHAIN_ID,
          isCustomChain: false,
          blockExplorerUrls: ["https://zondscan.com", "https://other.example"],
          defaultBlockExplorerUrl: "https://zondscan.com",
        });
        expect(result.blockExplorerUrls).toEqual([
          "https://shorscan.com",
          "https://other.example",
        ]);
        expect(result.defaultBlockExplorerUrl).toBe("https://shorscan.com");
      });

      it("rewrites an upper-case chain id", async () => {
        const result = await read({
          ...legacy,
          chainId: V3_CHAIN_ID.replace("0x", "0X"),
          isCustomChain: false,
        });
        expect(result.blockExplorerUrls).toEqual(["https://shorscan.com"]);
        expect(result.defaultBlockExplorerUrl).toBe("https://shorscan.com");
      });

      it("rewrites the v3.zondscan.com value and drops the duplicate", async () => {
        const result = await read({
          chainId: V3_CHAIN_ID,
          isCustomChain: false,
          blockExplorerUrls: [
            "https://v3.zondscan.com",
            "https://zondscan.com",
          ],
          defaultBlockExplorerUrl: "https://v3.zondscan.com",
        });
        expect(result.blockExplorerUrls).toEqual(["https://shorscan.com"]);
        expect(result.defaultBlockExplorerUrl).toBe("https://shorscan.com");
      });
    });

    it("ships the v3 QNS registry as a canonical QIP-55 address", () => {
      expect(toChecksumAddress(V3_QNS_REGISTRY)).toBe(V3_QNS_REGISTRY);
    });

    it("should return default blockchains when none stored", async () => {
      const result = await StorageUtil.getAllBlockChains();
      // Returns QRL_BLOCKCHAINS from the mock
      expect(result).toHaveLength(1);
      expect(result[0].chainId).toBe("0x1");
    });

    it("should store and retrieve active blockchain", async () => {
      await StorageUtil.setAllBlockChains([chain1, chain2]);
      await StorageUtil.setActiveBlockChain("0x2");
      const result = await StorageUtil.getActiveBlockChain();
      expect(result.chainId).toBe("0x2");
    });

    it("applies edits to the default chain before any chain switch", async () => {
      const editedUrl = "https://edited.example.org/rpc";
      await StorageUtil.setAllBlockChains([
        {
          ...chain1,
          defaultRpcUrl: editedUrl,
          defaultBlockExplorerUrl: "",
          defaultIconUrl: "",
          isTestnet: true,
          defaultWsRpcUrl: "ws://localhost:8546",
          isCustomChain: false,
        },
      ]);
      const result = await StorageUtil.getActiveBlockChain();
      expect(result.defaultRpcUrl).toBe(editedUrl);
    });

    it("should return default blockchain when active not found", async () => {
      await StorageUtil.setActiveBlockChain("0x999");
      const result = await StorageUtil.getActiveBlockChain();
      expect(result.chainId).toBe("0x1");
    });

    it("persists a canonical QIP-55 QNS registry", async () => {
      await StorageUtil.setAllBlockChains([
        { ...chain1, qrnsRegistryAddress: ACCOUNT },
      ]);

      expect(localStore[profileStorageKey("BLOCKCHAINS")]).toEqual({
        ALL_BLOCKCHAINS: [{ ...chain1, qrnsRegistryAddress: ACCOUNT }],
      });
      expect(
        (await StorageUtil.getAllBlockChains())[0].qrnsRegistryAddress,
      ).toBe(ACCOUNT);
    });

    it.each([undefined, null, ""])(
      "stores an absent QNS registry without a field (%s)",
      async (qrnsRegistryAddress) => {
        await StorageUtil.setAllBlockChains([
          { ...chain1, qrnsRegistryAddress },
        ]);

        expect(localStore[profileStorageKey("BLOCKCHAINS")]).toEqual({
          ALL_BLOCKCHAINS: [{ ...chain1, qrnsRegistryAddress: undefined }],
        });
      },
    );

    it.each([
      LEGACY_ACCOUNT,
      WRONG_CHECKSUM_ACCOUNT,
      `q${ACCOUNT.slice(1)}`,
      `0x${ACCOUNT.slice(1)}`,
      `Q${ACCOUNT.slice(1).toLowerCase()}`,
    ])(
      "rejects an invalid QNS registry before persistence (%s)",
      async (qrnsRegistryAddress) => {
        await expect(
          StorageUtil.setAllBlockChains([{ ...chain1, qrnsRegistryAddress }]),
        ).rejects.toThrow("128 hexadecimal characters");
        expect(localStore[profileStorageKey("BLOCKCHAINS")]).toBeUndefined();
      },
    );

    it.each([
      LEGACY_ACCOUNT,
      WRONG_CHECKSUM_ACCOUNT,
      `q${ACCOUNT.slice(1)}`,
      `0x${ACCOUNT.slice(1)}`,
      `Q${ACCOUNT.slice(1).toLowerCase()}`,
    ])(
      "hides a stored noncanonical QNS registry without rewriting it (%s)",
      async (qrnsRegistryAddress) => {
        localStore[profileStorageKey("BLOCKCHAINS")] = {
          ALL_BLOCKCHAINS: [{ ...chain1, qrnsRegistryAddress }],
        };

        expect(
          (await StorageUtil.getAllBlockChains())[0].qrnsRegistryAddress,
        ).toBe(undefined);
        expect(localStore[profileStorageKey("BLOCKCHAINS")]).toEqual({
          ALL_BLOCKCHAINS: [{ ...chain1, qrnsRegistryAddress }],
        });
      },
    );
  });

  // ── Active page ────────────────────────────────────────────

  describe("Active page", () => {
    it("should store and retrieve active page", async () => {
      await StorageUtil.setActivePage("/settings");
      const result = await StorageUtil.getActivePage();
      expect(result).toBe("/settings");
    });

    it("should return empty string when no active page", async () => {
      const result = await StorageUtil.getActivePage();
      expect(result).toBe("");
    });

    it("should remove active page when set with empty string", async () => {
      await StorageUtil.setActivePage("/settings");
      await StorageUtil.setActivePage("");
      const result = await StorageUtil.getActivePage();
      expect(result).toBe("");
    });

    it("should clear active page", async () => {
      await StorageUtil.setActivePage("/settings");
      await StorageUtil.clearActivePage();
      const result = await StorageUtil.getActivePage();
      expect(result).toBe("");
    });
  });

  // ── Transaction values ─────────────────────────────────────

  describe("Transaction values", () => {
    it("should store and retrieve transaction values", async () => {
      await StorageUtil.setTransactionValues({
        receiverAddress: ACCOUNT_2,
        amount: 10,
      });
      const result = await StorageUtil.getTransactionValues();
      expect(result.receiverAddress).toBe(ACCOUNT_2);
      expect(result.amount).toBe(10);
    });

    it("should return defaults when no transaction values stored", async () => {
      const result = await StorageUtil.getTransactionValues();
      expect(result.receiverAddress).toBe("");
      expect(result.amount).toBe(0);
    });

    it("should set default values for missing fields", async () => {
      await StorageUtil.setTransactionValues({});
      const result = await StorageUtil.getTransactionValues();
      expect(result.receiverAddress).toBe("");
      expect(result.amount).toBe(0);
    });

    it("should clear transaction values", async () => {
      await StorageUtil.setTransactionValues({
        receiverAddress: ACCOUNT_2,
        amount: 5,
      });
      await StorageUtil.clearTransactionValues();
      const result = await StorageUtil.getTransactionValues();
      expect(result.receiverAddress).toBe("");
      expect(result.amount).toBe(0);
    });

    it("should store token details", async () => {
      const tokenDetails = {
        isQrc20Token: true,
        tokenContractAddress: "0xtoken",
        tokenDecimals: 18,
        tokenImage: "img.png",
        tokenBalance: "100",
        tokenName: "TestToken",
        tokenSymbol: "TST",
      };
      await StorageUtil.setTransactionValues({ tokenDetails });
      const result = await StorageUtil.getTransactionValues();
      expect(result.tokenDetails).toEqual(tokenDetails);
    });
  });

  // ── Token contracts ────────────────────────────────────────

  describe("Token contracts", () => {
    const token1 = {
      address: "0xtoken1",
      symbol: "TK1",
      decimals: 18,
      image: "tk1.png",
    };
    const token2 = {
      address: "0xtoken2",
      symbol: "TK2",
      decimals: 8,
      image: "tk2.png",
    };

    it("should store and retrieve token contracts list", async () => {
      await StorageUtil.setTokenContractsList(ACCOUNT, token1);
      const result = await StorageUtil.getTokenContractsList(ACCOUNT);
      expect(result).toEqual([token1]);
    });

    it("should return empty array when no tokens stored", async () => {
      const result = await StorageUtil.getTokenContractsList(ACCOUNT);
      expect(result).toEqual([]);
    });

    it("should append new token to existing list", async () => {
      await StorageUtil.setTokenContractsList(ACCOUNT, token1);
      await StorageUtil.setTokenContractsList(ACCOUNT, token2);
      const result = await StorageUtil.getTokenContractsList(ACCOUNT);
      expect(result).toEqual([token1, token2]);
    });

    it("should deduplicate by address (update existing token)", async () => {
      await StorageUtil.setTokenContractsList(ACCOUNT, token1);
      const updatedToken1 = { ...token1, symbol: "TK1_V2" };
      await StorageUtil.setTokenContractsList(ACCOUNT, updatedToken1);
      const result = await StorageUtil.getTokenContractsList(ACCOUNT);
      expect(result).toEqual([updatedToken1]);
    });

    it("should clear a specific token from the list", async () => {
      await StorageUtil.setTokenContractsList(ACCOUNT, token1);
      await StorageUtil.setTokenContractsList(ACCOUNT, token2);
      await StorageUtil.clearFromTokenContractsList(ACCOUNT, "0xtoken1");
      const result = await StorageUtil.getTokenContractsList(ACCOUNT);
      expect(result).toEqual([token2]);
    });

    it("should keep tokens separate per account", async () => {
      await StorageUtil.setTokenContractsList(ACCOUNT, token1);
      await StorageUtil.setTokenContractsList(ACCOUNT_2, token2);
      expect(await StorageUtil.getTokenContractsList(ACCOUNT)).toEqual([
        token1,
      ]);
      expect(await StorageUtil.getTokenContractsList(ACCOUNT_2)).toEqual([
        token2,
      ]);
    });
  });

  // ── DApps request data (session storage) ───────────────────

  describe("DApps request data", () => {
    const requestData = {
      method: "qrl_requestAccounts",
    } satisfies DAppRequestType;

    it("should store and retrieve DApp request data", async () => {
      await StorageUtil.setDAppsRequestData(requestData);
      const result = await StorageUtil.getDAppsRequestData();
      expect(result).toEqual(requestData);
    });

    it("should return undefined when no request data", async () => {
      const result = await StorageUtil.getDAppsRequestData();
      expect(result).toBeUndefined();
    });

    it("should clear DApp request data", async () => {
      await StorageUtil.setDAppsRequestData(requestData);
      await StorageUtil.clearDAppsRequestData();
      const result = await StorageUtil.getDAppsRequestData();
      expect(result).toBeUndefined();
    });
  });

  // ── DApps connected accounts ───────────────────────────────

  describe("DApps connected accounts", () => {
    const connectedChain = {
      chainId: "0x2",
      chainName: "Connected Chain",
      rpcUrls: ["https://rpc.example"],
      blockExplorerUrls: [],
      nativeCurrency: { name: "Quanta", symbol: "Quanta", decimals: 18 },
      iconUrls: [],
      defaultRpcUrl: "https://rpc.example",
      defaultBlockExplorerUrl: "",
      defaultIconUrl: "",
      defaultWsRpcUrl: "",
      isTestnet: true,
      isCustomChain: false,
    };
    const connectedData = {
      urlOrigin: "https://example.com",
      accounts: [ACCOUNT],
      blockchains: [],
      permissions: [],
    } satisfies ConnectedAccountsDataType;

    it("should store and retrieve connected accounts data", async () => {
      await StorageUtil.setDAppsConnectedAccountsData(connectedData);
      const result = await StorageUtil.getDAppsConnectedAccountsData(
        "https://example.com",
      );
      expect(result?.urlOrigin).toBe("https://example.com");
      expect(result?.accounts).toEqual([ACCOUNT]);
    });

    it("stores and returns only a canonical QNS registry for dApp chains", async () => {
      await StorageUtil.setDAppsConnectedAccountsData({
        ...connectedData,
        blockchains: [{ ...connectedChain, qrnsRegistryAddress: ACCOUNT }],
      });

      const result = await StorageUtil.getDAppsConnectedAccountsData(
        connectedData.urlOrigin,
      );
      expect(result?.blockchains[0].qrnsRegistryAddress).toBe(ACCOUNT);
      expect(localStore[profileStorageKey("DAPPS")]).toEqual({
        ALL_DAPPS: {
          [connectedData.urlOrigin]: {
            ...connectedData,
            blockchains: [{ ...connectedChain, qrnsRegistryAddress: ACCOUNT }],
          },
        },
      });
    });

    it.each([undefined, null, ""])(
      "stores an absent dApp-chain QNS registry without a field (%s)",
      async (qrnsRegistryAddress) => {
        await StorageUtil.setDAppsConnectedAccountsData({
          ...connectedData,
          blockchains: [{ ...connectedChain, qrnsRegistryAddress }],
        });

        expect(localStore[profileStorageKey("DAPPS")]).toEqual({
          ALL_DAPPS: {
            [connectedData.urlOrigin]: {
              ...connectedData,
              blockchains: [
                { ...connectedChain, qrnsRegistryAddress: undefined },
              ],
            },
          },
        });
      },
    );

    it.each([
      LEGACY_ACCOUNT,
      WRONG_CHECKSUM_ACCOUNT,
      `q${ACCOUNT.slice(1)}`,
      `0x${ACCOUNT.slice(1)}`,
      `Q${ACCOUNT.slice(1).toLowerCase()}`,
    ])(
      "rejects a noncanonical QNS registry before storing a dApp chain (%s)",
      async (qrnsRegistryAddress) => {
        await expect(
          StorageUtil.setDAppsConnectedAccountsData({
            ...connectedData,
            blockchains: [{ ...connectedChain, qrnsRegistryAddress }],
          }),
        ).rejects.toThrow("canonical uppercase-Q address");
        expect(localStore[profileStorageKey("DAPPS")]).toBeUndefined();
      },
    );

    it("hides a noncanonical QNS registry from a stored dApp chain without rewriting it", async () => {
      const registryAddress = `q${ACCOUNT.slice(1)}`;
      localStore[profileStorageKey("DAPPS")] = {
        ALL_DAPPS: {
          [connectedData.urlOrigin]: {
            ...connectedData,
            blockchains: [
              { ...connectedChain, qrnsRegistryAddress: registryAddress },
            ],
          },
        },
      };

      const result = await StorageUtil.getDAppsConnectedAccountsData(
        connectedData.urlOrigin,
      );
      expect(result?.blockchains[0].qrnsRegistryAddress).toBeUndefined();
      expect(localStore[profileStorageKey("DAPPS")]).toEqual({
        ALL_DAPPS: {
          [connectedData.urlOrigin]: {
            ...connectedData,
            blockchains: [
              { ...connectedChain, qrnsRegistryAddress: registryAddress },
            ],
          },
        },
      });
    });

    it("should return undefined for unknown origin", async () => {
      const result = await StorageUtil.getDAppsConnectedAccountsData(
        "https://unknown.com",
      );
      expect(result).toBeUndefined();
    });

    // "null" is how an opaque origin serializes and "file://" is how
    // Chromium serializes every local file, so neither names one site.
    it.each(["null", "file://"])(
      "refuses to store a grant under %s",
      async (urlOrigin) => {
        await expect(
          StorageUtil.setDAppsConnectedAccountsData({
            ...connectedData,
            urlOrigin,
          }),
        ).rejects.toThrow("Invalid stored dApp identity");
        await expect(
          StorageUtil.addDAppChain(urlOrigin, connectedChain),
        ).rejects.toThrow("Invalid stored dApp chain identity");
        expect(localStore[profileStorageKey("DAPPS")]).toBeUndefined();
      },
    );

    it.each(["null", "file://"])(
      "leaves a grant stored under %s inert and the others readable",
      async (urlOrigin) => {
        localStore[profileStorageKey("DAPPS")] = {
          ALL_DAPPS: {
            [urlOrigin]: { ...connectedData, urlOrigin },
            [connectedData.urlOrigin]: connectedData,
          },
        };

        await expect(
          StorageUtil.getDAppsConnectedAccountsData(urlOrigin),
        ).resolves.toBeUndefined();
        await expect(
          StorageUtil.getDAppsConnectedAccountsData(connectedData.urlOrigin),
        ).resolves.toMatchObject({ accounts: [ACCOUNT] });
      },
    );

    it("should clear connected accounts for a specific origin", async () => {
      await StorageUtil.setDAppsConnectedAccountsData(connectedData);
      await StorageUtil.clearDAppsConnectedAccountsData("https://example.com");
      const result = await StorageUtil.getDAppsConnectedAccountsData(
        "https://example.com",
      );
      expect(result).toBeUndefined();
    });

    it("should keep data for other origins when clearing one", async () => {
      const otherData = {
        ...connectedData,
        urlOrigin: "https://other.com",
        accounts: [ACCOUNT_2],
      };
      await StorageUtil.setDAppsConnectedAccountsData(connectedData);
      await StorageUtil.setDAppsConnectedAccountsData(otherData);
      await StorageUtil.clearDAppsConnectedAccountsData("https://example.com");

      const result =
        await StorageUtil.getDAppsConnectedAccountsData("https://other.com");
      expect(result?.accounts).toEqual([ACCOUNT_2]);
    });

    it("hides a legacy session without rewriting its stored recovery data", async () => {
      const legacySession = {
        urlOrigin: "https://legacy.example",
        accounts: [LEGACY_ACCOUNT],
        blockchains: [],
        permissions: [],
      };
      localStore[profileStorageKey("DAPPS")] = {
        ALL_DAPPS: {
          [legacySession.urlOrigin]: legacySession,
        },
      };

      await expect(
        StorageUtil.getDAppsConnectedAccountsData(legacySession.urlOrigin),
      ).resolves.toBeUndefined();
      expect(localStore[profileStorageKey("DAPPS")]).toEqual({
        ALL_DAPPS: {
          [legacySession.urlOrigin]: {
            urlOrigin: legacySession.urlOrigin,
            accounts: [LEGACY_ACCOUNT],
            blockchains: [],
            permissions: [],
          },
        },
      });
    });
  });

  // ── Ledger accounts ────────────────────────────────────────

  describe("Ledger accounts", () => {
    const ledgerAccount1 = {
      address: ACCOUNT,
      derivationPath: "m/44'/238'/0'/0/0",
      publicKey: "0xpub1",
      index: 0,
    };
    const ledgerAccount2 = {
      address: ACCOUNT_2,
      derivationPath: "m/44'/238'/0'/0/1",
      publicKey: "0xpub2",
      index: 1,
    };

    it("should store and retrieve ledger accounts", async () => {
      await StorageUtil.setLedgerAccounts([ledgerAccount1]);
      const result = await StorageUtil.getLedgerAccounts();
      expect(result).toEqual([ledgerAccount1]);
    });

    it("should return empty array when no ledger accounts", async () => {
      const result = await StorageUtil.getLedgerAccounts();
      expect(result).toEqual([]);
    });

    it("should clear ledger accounts", async () => {
      await StorageUtil.setLedgerAccounts([ledgerAccount1]);
      await StorageUtil.clearLedgerAccounts();
      const result = await StorageUtil.getLedgerAccounts();
      expect(result).toEqual([]);
    });

    it("should check if address is a ledger account", async () => {
      await StorageUtil.setLedgerAccounts([ledgerAccount1]);
      expect(await StorageUtil.isLedgerAccount(ACCOUNT)).toBe(true);
      expect(await StorageUtil.isLedgerAccount(ACCOUNT_2)).toBe(false);
    });

    it("should check ledger account case-insensitively", async () => {
      await StorageUtil.setLedgerAccounts([ledgerAccount1]);
      expect(await StorageUtil.isLedgerAccount(ACCOUNT.toLowerCase())).toBe(
        true,
      );
    });

    it("should get ledger account by address", async () => {
      await StorageUtil.setLedgerAccounts([ledgerAccount1, ledgerAccount2]);
      const result = await StorageUtil.getLedgerAccountByAddress(ACCOUNT_2);
      expect(result).toEqual(ledgerAccount2);
    });

    it("should return undefined for unknown ledger address", async () => {
      await StorageUtil.setLedgerAccounts([ledgerAccount1]);
      const result = await StorageUtil.getLedgerAccountByAddress(
        `Q${"0".repeat(128)}`,
      );
      expect(result).toBeUndefined();
    });

    it("should add ledger account to all accounts", async () => {
      await StorageUtil.addLedgerAccountToAllAccounts(ACCOUNT);
      const allAccounts = await StorageUtil.getAllAccounts();
      expect(allAccounts).toContain(ACCOUNT);
    });

    it("should not duplicate when adding ledger account to all accounts", async () => {
      await StorageUtil.addLedgerAccountToAllAccounts(ACCOUNT);
      await StorageUtil.addLedgerAccountToAllAccounts(ACCOUNT);
      const allAccounts = await StorageUtil.getAllAccounts();
      expect(allAccounts.filter((a) => a === ACCOUNT)).toHaveLength(1);
    });

    it("should handle case-insensitive duplicate check for ledger accounts", async () => {
      await StorageUtil.addLedgerAccountToAllAccounts(ACCOUNT);
      await StorageUtil.addLedgerAccountToAllAccounts(ACCOUNT.toLowerCase());
      const allAccounts = await StorageUtil.getAllAccounts();
      expect(allAccounts).toHaveLength(1);
    });

    it("should remove ledger account from all accounts", async () => {
      await StorageUtil.setAllAccounts([ACCOUNT, ACCOUNT_2]);
      await StorageUtil.removeLedgerAccountFromAllAccounts(ACCOUNT);
      const allAccounts = await StorageUtil.getAllAccounts();
      expect(allAccounts).toEqual([ACCOUNT_2]);
    });
  });

  // ── Transaction history ────────────────────────────────────

  describe("Transaction history", () => {
    const storedTransactions = (account: string) =>
      getStoredValue(
        localStore[profileStorageKey("TX_HISTORY")],
        "ALL_TX_HISTORY",
        account,
        "0x1",
        "transactions",
      );

    describe("getTransactionHistory", () => {
      it("should return empty array when no history exists", async () => {
        const result = await StorageUtil.getTransactionHistory(ACCOUNT);
        expect(result).toEqual([]);
      });

      it("should return stored transactions for account and chain", async () => {
        const entries = [makeStoredTxEntry()];
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT]: { "0x1": { transactions: entries } },
          },
        };

        const result = await StorageUtil.getTransactionHistory(ACCOUNT);
        expect(result).toEqual(entries);
      });

      it("should return empty array for different account", async () => {
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT]: { "0x1": { transactions: [makeStoredTxEntry()] } },
          },
        };

        const result = await StorageUtil.getTransactionHistory(ACCOUNT_2);
        expect(result).toEqual([]);
      });
    });

    describe("setTransactionHistoryEntry", () => {
      it("should initialize nested structure when storage is empty", async () => {
        const entry = makeTxEntry();
        await StorageUtil.setTransactionHistoryEntry(ACCOUNT, entry);

        expect(storedTransactions(ACCOUNT)).toEqual([
          { ...entry, isZrc20Token: entry.isQrc20Token },
        ]);
      });

      it("should prepend new entry to existing transactions", async () => {
        const existing = makeStoredTxEntry({
          id: "0xold",
          transactionHash: "0xold",
        });
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT]: { "0x1": { transactions: [existing] } },
          },
        };

        const newEntry = makeTxEntry({
          id: "0xnew",
          transactionHash: "0xnew",
          amount: 5,
        });
        await StorageUtil.setTransactionHistoryEntry(ACCOUNT, newEntry);

        expect(storedTransactions(ACCOUNT)).toEqual([
          { ...newEntry, isZrc20Token: newEntry.isQrc20Token },
          existing,
        ]);
      });

      it("should deduplicate by transactionHash", async () => {
        const existing = makeStoredTxEntry({ amount: 2.5 });
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT]: { "0x1": { transactions: [existing] } },
          },
        };

        const updated = makeTxEntry({ status: false });
        await StorageUtil.setTransactionHistoryEntry(ACCOUNT, updated);

        expect(storedTransactions(ACCOUNT)).toEqual([
          { ...updated, isZrc20Token: updated.isQrc20Token },
        ]);
      });

      it("should not affect other accounts in storage", async () => {
        const otherEntry = makeStoredTxEntry({
          id: "0xother",
          transactionHash: "0xother",
        });
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT_2]: { "0x1": { transactions: [otherEntry] } },
          },
        };

        await StorageUtil.setTransactionHistoryEntry(ACCOUNT, makeTxEntry());

        expect(storedTransactions(ACCOUNT_2)).toEqual([otherEntry]);
      });
    });

    describe("clearTransactionHistory", () => {
      it("should clear transactions for the account", async () => {
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT]: { "0x1": { transactions: [makeStoredTxEntry()] } },
          },
        };

        await StorageUtil.clearTransactionHistory(ACCOUNT);

        expect(storedTransactions(ACCOUNT)).toEqual([]);
      });

      it("should do nothing when no history exists", async () => {
        await StorageUtil.clearTransactionHistory(ACCOUNT);
        expect(localStore[profileStorageKey("TX_HISTORY")]).toBeUndefined();
      });

      it("should not affect other accounts when clearing", async () => {
        const otherEntry = makeStoredTxEntry({
          id: "0xother",
          transactionHash: "0xother",
        });
        localStore[profileStorageKey("TX_HISTORY")] = {
          ALL_TX_HISTORY: {
            [ACCOUNT]: { "0x1": { transactions: [makeStoredTxEntry()] } },
            [ACCOUNT_2]: { "0x1": { transactions: [otherEntry] } },
          },
        };

        await StorageUtil.clearTransactionHistory(ACCOUNT);

        expect(storedTransactions(ACCOUNT)).toEqual([]);
        expect(storedTransactions(ACCOUNT_2)).toEqual([otherEntry]);
      });
    });
  });

  describe("Contacts", () => {
    it("should clear contacts", async () => {
      await StorageUtil.setContacts([{ name: "Alice", address: ACCOUNT }]);
      await StorageUtil.clearContacts();
      const result = await StorageUtil.getContacts();
      expect(result).toEqual([]);
    });

    it("canonicalizes contacts and hides legacy entries from live flows", async () => {
      await StorageUtil.setContacts([
        { name: "Alice", address: ACCOUNT.toLowerCase() },
      ]);
      expect(await StorageUtil.getContacts()).toEqual([
        { name: "Alice", address: ACCOUNT },
      ]);

      const contacts = getStoredValue(
        localStore[profileStorageKey("CONTACTS")],
        "ALL_CONTACTS",
      );
      if (!isArrayOf(contacts, isContact)) {
        throw new Error("Expected stored contacts");
      }
      contacts.push({
        name: "Legacy",
        address: LEGACY_ACCOUNT,
      });
      expect(await StorageUtil.getContacts()).toEqual([
        { name: "Alice", address: ACCOUNT },
      ]);
      expect(localStore[profileStorageKey("CONTACTS")]).toEqual({
        ALL_CONTACTS: [
          { name: "Alice", address: ACCOUNT },
          { name: "Legacy", address: LEGACY_ACCOUNT },
        ],
      });
    });
  });

  describe("Account labels", () => {
    it("should set a single account label", async () => {
      await StorageUtil.setAccountLabel(ACCOUNT, "My Main Account");
      const labels = await StorageUtil.getAccountLabels();
      expect(labels[ACCOUNT]).toBe("My Main Account");
    });

    it("should preserve existing labels when setting a single label", async () => {
      await StorageUtil.setAccountLabels({
        [ACCOUNT]: "Account 1",
      });
      await StorageUtil.setAccountLabel(ACCOUNT_2, "Account 2");
      const labels = await StorageUtil.getAccountLabels();
      expect(labels[ACCOUNT]).toBe("Account 1");
      expect(labels[ACCOUNT_2]).toBe("Account 2");
    });

    it("should clear all account labels", async () => {
      await StorageUtil.setAccountLabels({
        [ACCOUNT]: "Account 1",
        [ACCOUNT_2]: "Account 2",
      });
      await StorageUtil.clearAccountLabels();
      const labels = await StorageUtil.getAccountLabels();
      expect(labels).toEqual({});
    });
  });

  describe("clearAllData", () => {
    it("should clear all data from local storage", async () => {
      await StorageUtil.setAllAccounts([ACCOUNT]);
      await StorageUtil.setActivePage("/settings");
      await StorageUtil.clearAllData();
      expect(await StorageUtil.getSettings()).toEqual({});
      expect(await StorageUtil.getActivePage()).toBe("");
    });
  });

  // ── Price cache ──────────────────────────────────────────

  describe("Price cache", () => {
    it("should store and retrieve price cache", async () => {
      const cache = {
        prices: { usd: 1.5, eur: 1.3 },
        change24h: { usd: 2.5, eur: 2.1 },
        timestamp: Date.now(),
      };
      await StorageUtil.setPriceCache(cache);
      const result = await StorageUtil.getPriceCache();
      expect(result).toEqual(cache);
    });

    it("should return null when no price cache exists", async () => {
      const result = await StorageUtil.getPriceCache();
      expect(result).toBeNull();
    });

    it("should overwrite existing price cache", async () => {
      const cache1 = {
        prices: { usd: 1.0 },
        change24h: { usd: 1.0 },
        timestamp: 1000,
      };
      const cache2 = {
        prices: { usd: 2.0, eur: 1.8 },
        change24h: { usd: 3.0, eur: 2.5 },
        timestamp: 2000,
      };
      await StorageUtil.setPriceCache(cache1);
      await StorageUtil.setPriceCache(cache2);
      const result = await StorageUtil.getPriceCache();
      expect(result).toEqual(cache2);
    });
  });

  // ── Settings (showBalanceAndPrice) ──────────────────────

  describe("Settings", () => {
    it("should store and retrieve settings with showBalanceAndPrice", async () => {
      await StorageUtil.setSettings({
        showBalanceAndPrice: false,
        currency: "EUR",
      });
      const result = await StorageUtil.getSettings();
      expect(result.showBalanceAndPrice).toBe(false);
      expect(result.currency).toBe("EUR");
    });

    it("should return empty object when no settings stored", async () => {
      const result = await StorageUtil.getSettings();
      expect(result).toEqual({});
    });

    it("should preserve showBalanceAndPrice default as undefined", async () => {
      await StorageUtil.setSettings({ currency: "USD" });
      const result = await StorageUtil.getSettings();
      expect(result.showBalanceAndPrice).toBeUndefined();
    });
  });

  // ── updateTransactionHistoryEntry ──

  describe("updateTransactionHistoryEntry", () => {
    it("reconciles an old failure with a verified receipt while preserving terminal evidence", async () => {
      await StorageUtil.setTransactionHistoryEntry(
        ACCOUNT,
        makeTxEntry({
          pendingStatus: "failed",
          status: false,
          blockNumber: "",
        }),
      );
      const [entry] = await StorageUtil.getTransactionHistory(ACCOUNT);
      await StorageUtil.updateTransactionHistoryEntry(
        ACCOUNT,
        entry.transactionHash,
        {
          pendingStatus: "confirmed",
          status: true,
          blockNumber: "99",
          receiptStatusVerified: true,
        },
      );
      await StorageUtil.updateTransactionHistoryEntry(
        ACCOUNT,
        entry.transactionHash,
        {
          pendingStatus: "unknown",
          status: false,
        },
      );
      const [updated] = await StorageUtil.getTransactionHistory(ACCOUNT);
      expect(updated.pendingStatus).toBe("confirmed");
      expect(updated.status).toBe(true);
      expect(updated.blockNumber).toBe("99");
    });

    it("should update a specific transaction by hash", async () => {
      const entry1 = makeTxEntry({
        transactionHash: "0xhash1",
        id: "0xhash1",
        pendingStatus: "pending",
      });
      const entry2 = makeTxEntry({
        transactionHash: "0xhash2",
        id: "0xhash2",
        pendingStatus: "pending",
      });

      await StorageUtil.setTransactionHistoryEntry(ACCOUNT, entry1);
      await StorageUtil.setTransactionHistoryEntry(ACCOUNT, entry2);

      await StorageUtil.updateTransactionHistoryEntry(ACCOUNT, "0xhash1", {
        pendingStatus: "confirmed",
        status: true,
      });

      const history = await StorageUtil.getTransactionHistory(ACCOUNT);
      const updated = history.find((tx) => tx.transactionHash === "0xhash1");
      const unchanged = history.find((tx) => tx.transactionHash === "0xhash2");

      expect(updated?.pendingStatus).toBe("confirmed");
      expect(updated?.status).toBe(true);
      expect(unchanged?.pendingStatus).toBe("pending");
    });

    it("should not modify other transactions when updating one", async () => {
      const entry = makeTxEntry({
        transactionHash: "0xonly",
        id: "0xonly",
        amount: 5,
      });
      await StorageUtil.setTransactionHistoryEntry(ACCOUNT, entry);

      await StorageUtil.updateTransactionHistoryEntry(ACCOUNT, "0xonly", {
        pendingStatus: "failed",
      });

      const history = await StorageUtil.getTransactionHistory(ACCOUNT);
      expect(history).toHaveLength(1);
      expect(history[0].amount).toBe(5);
      expect(history[0].pendingStatus).toBe("failed");
    });
  });

  // ── getPendingTransactions ──

  describe("getPendingTransactions", () => {
    it("should return only pending transactions", async () => {
      const pending = makeTxEntry({
        transactionHash: "0xpending",
        id: "0xpending",
        pendingStatus: "pending",
      });
      const confirmed = makeTxEntry({
        transactionHash: "0xconfirmed",
        id: "0xconfirmed",
        pendingStatus: "confirmed",
      });

      await StorageUtil.setTransactionHistoryEntry(ACCOUNT, pending);
      await StorageUtil.setTransactionHistoryEntry(ACCOUNT, confirmed);

      const result = await StorageUtil.getPendingTransactions(ACCOUNT);
      expect(result).toHaveLength(1);
      expect(result[0].transactionHash).toBe("0xpending");
    });

    it("should return empty array when no pending transactions", async () => {
      const confirmed = makeTxEntry({
        transactionHash: "0xdone",
        id: "0xdone",
        pendingStatus: "confirmed",
      });

      await StorageUtil.setTransactionHistoryEntry(ACCOUNT, confirmed);

      const result = await StorageUtil.getPendingTransactions(ACCOUNT);
      expect(result).toEqual([]);
    });

    it("should return empty array for account with no history", async () => {
      const result = await StorageUtil.getPendingTransactions(ACCOUNT);
      expect(result).toEqual([]);
    });
  });
});

describe("storageUtil module boundary", () => {
  // storageUtil deliberately copies the returned-accounts caveat literal.
  // middlewareTypes has a runtime
  // dependency on @theqrl/qrl-wallet-provider, and importing a *value* from
  // it (type-only imports are erased at build) pulls that provider into every
  // bundle touching storageUtil, including the popup, which has no Buffer
  // polyfill: the page then dies at module init with "Buffer is not defined"
  // and renders blank. These are the tripwires for both halves of that.
  const readSource = async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    return fs.readFileSync(
      path.resolve(process.cwd(), "src/utilities/storageUtil.ts"),
      "utf8",
    );
  };

  it("imports middlewareTypes as types only", async () => {
    const raw = await readSource();
    // The import spans several lines, so match the whole statement.
    const statement = raw.match(
      /import\s+(type\s+)?\{[^}]*\}\s+from\s+"@\/scripts\/middlewares\/middlewareTypes"/,
    );
    expect(statement).not.toBeNull();
    expect(statement?.[1], "must be a type-only import").toBeTruthy();
  });

  it("keeps the copied caveat literal in sync with CAVEAT_TYPES", async () => {
    const raw = await readSource();
    const { CAVEAT_TYPES } =
      await import("@/scripts/middlewares/middlewareTypes");
    const match = raw.match(
      /const RESTRICT_RETURNED_ACCOUNTS_CAVEAT = "([^"]+)"/,
    );
    expect(match?.[1]).toBe(CAVEAT_TYPES.RESTRICT_RETURNED_ACCOUNTS);
  });
});

describe("clearDAppsRequestDataForRequestId", () => {
  let StorageUtil: typeof import("@/utilities/storageUtil").default;

  beforeEach(async () => {
    clearStore(sessionStore);
    vi.resetModules();
    StorageUtil = (await import("@/utilities/storageUtil")).default;
  });

  it("clears the slot when it still holds the given request", async () => {
    await StorageUtil.setDAppsRequestData({
      method: "qrl_sendTransaction",
      requestId: "request-a",
    });

    await StorageUtil.clearDAppsRequestDataForRequestId("request-a");

    expect(await StorageUtil.getDAppsRequestData()).toBeUndefined();
  });

  it("leaves a newer request that took the slot in the meantime", async () => {
    await StorageUtil.setDAppsRequestData({
      method: "qrl_signMessage",
      requestId: "request-b",
    });

    await StorageUtil.clearDAppsRequestDataForRequestId("request-a");

    expect(await StorageUtil.getDAppsRequestData()).toMatchObject({
      requestId: "request-b",
    });
  });

  it("clears unconditionally when no request id is given", async () => {
    await StorageUtil.setDAppsRequestData({
      method: "qrl_signMessage",
      requestId: "request-b",
    });

    await StorageUtil.clearDAppsRequestDataForRequestId(undefined);

    expect(await StorageUtil.getDAppsRequestData()).toBeUndefined();
  });

  it("is safe on an empty slot", async () => {
    await expect(
      StorageUtil.clearDAppsRequestDataForRequestId("request-a"),
    ).resolves.toBeUndefined();
  });
});
