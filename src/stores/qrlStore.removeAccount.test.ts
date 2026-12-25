import { describe, expect, it, vi, beforeEach } from "vitest";
import { toChecksumAddress } from "@theqrl/wallet.js";

const { mockGetBalance, mockIsListening } = vi.hoisted(() => ({
  mockGetBalance: vi.fn().mockResolvedValue(BigInt(0)),
  mockIsListening: vi.fn().mockResolvedValue(true),
}));

vi.mock("@theqrl/web3", () => {
  class MockWeb3 {
    static providers = { HttpProvider: vi.fn() };
    qrl = { getBalance: mockGetBalance, net: { isListening: mockIsListening } };
  }
  return {
    __esModule: true,
    default: MockWeb3,
    utils: { fromPlanck: (v: bigint) => (Number(v) / 1e18).toString() },
  };
});

const { mockStorage } = vi.hoisted(() => ({
  mockStorage: {
    getAllAccounts: vi.fn().mockResolvedValue([]),
    setAllAccounts: vi.fn().mockResolvedValue(undefined),
    getKeystores: vi.fn().mockResolvedValue([]),
    setKeystores: vi.fn().mockResolvedValue(undefined),
    getAllBlockChains: vi.fn().mockResolvedValue([]),
    getActiveBlockChain: vi.fn().mockResolvedValue(""),
    setActiveBlockChain: vi.fn().mockResolvedValue(undefined),
    getActiveAccount: vi.fn().mockResolvedValue(""),
    setActiveAccount: vi.fn().mockResolvedValue(undefined),
    clearActiveAccount: vi.fn().mockResolvedValue(undefined),
    clearAllAccountData: vi.fn().mockResolvedValue(undefined),
    removeAccountFromAllDApps: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/utilities/storageUtil", () => ({
  __esModule: true,
  default: mockStorage,
}));

import { removeWebLocks, stubWebLocks } from "@/utilities/__mocks__/webLocks";
import QrlStore from "./qrlStore";

const SOFTWARE = toChecksumAddress(`Q${"a".repeat(128)}`);
const SECOND = toChecksumAddress(`Q${"b".repeat(128)}`);
// Keystores store the address lowercased behind the Q prefix; the UI passes
// the checksummed form, so every comparison has to be case-insensitive.
const keystoreFor = (address: string) => ({
  address: `Q${address.slice(1).toLowerCase()}`,
});

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("QrlStore.removeAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStorage.getAllBlockChains.mockResolvedValue([]);
    mockStorage.getActiveBlockChain.mockResolvedValue("");
  });

  const createStore = async () => {
    const store = new QrlStore();
    await flush();
    vi.clearAllMocks();
    return store;
  };

  it("propagates corrupt keystores before any account removal writes", async () => {
    const { KeystoreStorageCorruptError } = await vi.importActual<
      typeof import("@/utilities/storageUtil")
    >("@/utilities/storageUtil");
    const error = new KeystoreStorageCorruptError();
    const store = await createStore();
    mockStorage.getKeystores.mockRejectedValueOnce(error);

    await expect(store.removeAccount(SECOND)).rejects.toBe(error);

    expect(mockStorage.setAllAccounts).not.toHaveBeenCalled();
    expect(mockStorage.setKeystores).not.toHaveBeenCalled();
    expect(mockStorage.removeAccountFromAllDApps).not.toHaveBeenCalled();
    expect(mockStorage.clearAllAccountData).not.toHaveBeenCalled();
    expect(mockStorage.setActiveAccount).not.toHaveBeenCalled();
    expect(mockStorage.clearActiveAccount).not.toHaveBeenCalled();
  });

  it("removes the keystore, the accounts entry, dApp grants and per-account data", async () => {
    mockStorage.getKeystores.mockResolvedValue([
      keystoreFor(SOFTWARE),
      keystoreFor(SECOND),
    ]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, SECOND]);
    mockStorage.getActiveAccount.mockResolvedValue(SOFTWARE);

    const store = await createStore();
    await store.removeAccount(SECOND);

    expect(mockStorage.setAllAccounts).toHaveBeenCalledWith([SOFTWARE]);
    expect(mockStorage.setKeystores).toHaveBeenCalledWith([
      keystoreFor(SOFTWARE),
    ]);
    expect(mockStorage.removeAccountFromAllDApps).toHaveBeenCalledWith(SECOND);
    expect(mockStorage.clearAllAccountData).toHaveBeenCalledWith(SECOND);
  });

  it("deletes the keystore last, after the recoverable steps", async () => {
    // An interrupted removal (Chrome destroys the popup the moment it loses
    // focus) must not leave a listed account whose seed is already gone.
    mockStorage.getKeystores.mockResolvedValue([
      keystoreFor(SOFTWARE),
      keystoreFor(SECOND),
    ]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, SECOND]);
    mockStorage.getActiveAccount.mockResolvedValue(SOFTWARE);

    const order: string[] = [];
    mockStorage.setAllAccounts.mockImplementation(() => {
      order.push("accounts");
      return Promise.resolve();
    });
    mockStorage.setKeystores.mockImplementation(() => {
      order.push("keystores");
      return Promise.resolve();
    });

    const store = await createStore();
    await store.removeAccount(SECOND);

    expect(order).toEqual(["accounts", "keystores"]);
  });

  it("reads and writes the keystores under one lock", async () => {
    mockStorage.getKeystores.mockResolvedValue([
      keystoreFor(SOFTWARE),
      keystoreFor(SECOND),
    ]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, SECOND]);
    mockStorage.getActiveAccount.mockResolvedValue(SOFTWARE);
    const store = await createStore();
    stubWebLocks(async (name, work) => {
      expect(name).toBe("myqrlwallet-keystores");
      expect(mockStorage.getKeystores).not.toHaveBeenCalled();
      const result = await work();
      expect(mockStorage.setKeystores).toHaveBeenCalledOnce();
      return result;
    });

    await store.removeAccount(SECOND);
    removeWebLocks();

    expect(mockStorage.setKeystores).toHaveBeenCalledOnce();
    expect.assertions(4);
  });

  it("refuses to remove the last keystore while other accounts remain", async () => {
    // Ledger accounts sit in the accounts list without a keystore. Emptying
    // KEYSTORES with accounts still listed makes the service worker report
    // a first-run wallet: onboarding, with no password gate, while usable
    // accounts remain.
    const LEDGER = toChecksumAddress(`Q${"c".repeat(128)}`);
    mockStorage.getKeystores.mockResolvedValue([keystoreFor(SOFTWARE)]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, LEDGER]);
    mockStorage.getActiveAccount.mockResolvedValue(LEDGER);

    const store = await createStore();

    await expect(store.removeAccount(SOFTWARE)).rejects.toThrow(
      "REMOVE_LAST_KEYSTORE_BLOCKED",
    );
    expect(mockStorage.setKeystores).not.toHaveBeenCalled();
    expect(mockStorage.setAllAccounts).not.toHaveBeenCalled();
  });

  it("allows removing a Ledger account, which has no keystore", async () => {
    const LEDGER = toChecksumAddress(`Q${"c".repeat(128)}`);
    mockStorage.getKeystores.mockResolvedValue([keystoreFor(SOFTWARE)]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, LEDGER]);
    mockStorage.getActiveAccount.mockResolvedValue(SOFTWARE);

    const store = await createStore();
    await store.removeAccount(LEDGER);

    expect(mockStorage.setAllAccounts).toHaveBeenCalledWith([SOFTWARE]);
    expect(mockStorage.setKeystores).toHaveBeenCalledWith([
      keystoreFor(SOFTWARE),
    ]);
  });

  it("re-points the active account when the removed one was active", async () => {
    mockStorage.getKeystores.mockResolvedValue([
      keystoreFor(SOFTWARE),
      keystoreFor(SECOND),
    ]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, SECOND]);
    mockStorage.getActiveAccount.mockResolvedValue(SECOND);

    const store = await createStore();
    await store.removeAccount(SECOND);

    expect(mockStorage.setActiveAccount).toHaveBeenCalledWith(SOFTWARE);
  });

  it("matches the keystore regardless of address casing", async () => {
    mockStorage.getKeystores.mockResolvedValue([
      keystoreFor(SOFTWARE),
      keystoreFor(SECOND),
    ]);
    mockStorage.getAllAccounts.mockResolvedValue([SOFTWARE, SECOND]);
    mockStorage.getActiveAccount.mockResolvedValue(SOFTWARE);

    const store = await createStore();
    await store.removeAccount(SECOND.toLowerCase());

    expect(mockStorage.setKeystores).toHaveBeenCalledWith([
      keystoreFor(SOFTWARE),
    ]);
  });
});
