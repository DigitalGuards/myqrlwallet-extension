import { afterEach, describe, expect, it, vi } from "vitest";
import QrlStore from "./qrlStore";
import { deferred } from "@/test-utils/deferred";
import StorageUtil from "@/utilities/storageUtil";
import { DEFAULT_BLOCKCHAIN } from "@/configuration/qrlBlockchainConfig";

afterEach(() => vi.restoreAllMocks());

it("a stale startup cannot clear an account during unlock initialization", async () => {
  const initializeSpy = vi.spyOn(QrlStore.prototype, "initializeBlockchain");
  initializeSpy.mockResolvedValue();
  vi.spyOn(QrlStore.prototype, "refreshBlockchainData").mockResolvedValue();
  const firstNetwork = deferred<undefined>();
  const secondNetwork = deferred<undefined>();
  const network = vi
    .spyOn(QrlStore.prototype, "fetchQrlConnection")
    .mockReturnValueOnce(firstNetwork.promise)
    .mockReturnValueOnce(secondNetwork.promise);
  const fetchAccounts = vi
    .spyOn(QrlStore.prototype, "fetchAccounts")
    .mockResolvedValue();
  const validate = vi
    .spyOn(QrlStore.prototype, "validateActiveAccount")
    .mockResolvedValue();
  vi.spyOn(QrlStore.prototype, "startBalancePolling").mockImplementation(
    () => undefined,
  );
  const store = new QrlStore();
  initializeSpy.mockRestore();

  const first = QrlStore.prototype.initializeBlockchain.call(store);
  await vi.waitFor(() => {
    expect(network).toHaveBeenCalledTimes(1);
  });
  const second = QrlStore.prototype.initializeBlockchain.call(store);
  await vi.waitFor(() => {
    expect(network).toHaveBeenCalledTimes(2);
  });
  firstNetwork.resolve(undefined);
  await first;
  expect(fetchAccounts).not.toHaveBeenCalled();
  expect(validate).not.toHaveBeenCalled();
  secondNetwork.resolve(undefined);
  await second;
  expect(fetchAccounts).toHaveBeenCalledTimes(1);
  expect(validate).toHaveBeenCalledTimes(1);
});

describe("active account hydration", () => {
  it("retains the current account while reading persistence", async () => {
    vi.spyOn(QrlStore.prototype, "initializeBlockchain").mockResolvedValue();
    const store = new QrlStore();
    const address = `Q${"a".repeat(128)}`;
    store.activeAccount = { accountAddress: address };
    store.qrlAccounts = {
      accounts: [{ accountAddress: address, accountBalance: "0" }],
      isLoading: false,
    };
    const { promise, resolve: release } = deferred<string>();
    vi.spyOn(StorageUtil, "getActiveAccount").mockReturnValue(promise);
    vi.spyOn(StorageUtil, "getAllAccounts").mockResolvedValue([address]);
    const hydration = store.validateActiveAccount();
    expect(store.activeAccount.accountAddress).toBe(address);
    release(address);
    await hydration;
    expect(store.activeAccount.accountAddress).toBe(address);
  });

  it("keeps the first account when its own account load overtakes the startup", async () => {
    // First import without a connection: the service worker has stored the
    // account and unlocked the wallet, which starts the initialization.
    // Onboarding then selects the account, and that load replaces the one
    // of the initialization before it could fill the list in memory.
    const address = `Q${"a".repeat(128)}`;
    const initializeSpy = vi.spyOn(QrlStore.prototype, "initializeBlockchain");
    initializeSpy.mockResolvedValue();
    vi.spyOn(QrlStore.prototype, "refreshBlockchainData").mockResolvedValue();
    vi.spyOn(QrlStore.prototype, "fetchQrlConnection").mockResolvedValue();
    vi.spyOn(QrlStore.prototype, "startBalancePolling").mockImplementation(
      () => undefined,
    );
    const startupLoad = deferred<string[]>();
    const selectionLoad = deferred<string[]>();
    const getAllAccounts = vi
      .spyOn(StorageUtil, "getAllAccounts")
      .mockReturnValueOnce(startupLoad.promise)
      .mockResolvedValueOnce([address])
      .mockReturnValueOnce(selectionLoad.promise)
      .mockResolvedValue([address]);
    let storedPointer = address;
    vi.spyOn(StorageUtil, "getActiveAccount").mockImplementation(() =>
      Promise.resolve(storedPointer),
    );
    vi.spyOn(StorageUtil, "setActiveAccount").mockResolvedValue();
    vi.spyOn(StorageUtil, "setAllAccounts").mockResolvedValue();
    vi.spyOn(StorageUtil, "clearActiveAccount").mockImplementation(() => {
      storedPointer = "";
      return Promise.resolve();
    });
    const store = new QrlStore();
    initializeSpy.mockRestore();

    const startup = QrlStore.prototype.initializeBlockchain.call(store);
    await vi.waitFor(() => {
      expect(getAllAccounts).toHaveBeenCalledTimes(1);
    });
    const selection = store.setActiveAccount(address);
    await vi.waitFor(() => {
      expect(getAllAccounts).toHaveBeenCalledTimes(3);
    });
    startupLoad.resolve([address]);
    await startup;
    expect(storedPointer).toBe(address);
    expect(store.activeAccount.accountAddress).toBe(address);
    selectionLoad.resolve([address]);
    store.qrlInstance = undefined;
    await selection;
    expect(store.activeAccount.accountAddress).toBe(address);
  });

  it("drops a pointer to an account that is no longer stored", async () => {
    vi.spyOn(QrlStore.prototype, "initializeBlockchain").mockResolvedValue();
    const store = new QrlStore();
    const removed = `Q${"a".repeat(128)}`;
    store.activeAccount = { accountAddress: removed };
    store.qrlAccounts = {
      accounts: [{ accountAddress: removed, accountBalance: "0" }],
      isLoading: false,
    };
    vi.spyOn(StorageUtil, "getActiveAccount").mockResolvedValue(removed);
    vi.spyOn(StorageUtil, "getAllAccounts").mockResolvedValue([
      `Q${"b".repeat(128)}`,
    ]);
    const clear = vi
      .spyOn(StorageUtil, "clearActiveAccount")
      .mockResolvedValue();
    await store.validateActiveAccount();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(store.activeAccount.accountAddress).toBe("");
  });

  it("writes nothing when no account is selected", async () => {
    // Clearing writes the accounts record back whole. During the first
    // setup that write could land on top of the first account.
    vi.spyOn(QrlStore.prototype, "initializeBlockchain").mockResolvedValue();
    const store = new QrlStore();
    vi.spyOn(StorageUtil, "getActiveAccount").mockResolvedValue("");
    vi.spyOn(StorageUtil, "getAllAccounts").mockResolvedValue([]);
    const clear = vi
      .spyOn(StorageUtil, "clearActiveAccount")
      .mockResolvedValue();
    await store.validateActiveAccount();
    expect(clear).not.toHaveBeenCalled();
    expect(store.activeAccount.accountAddress).toBe("");
  });
});

describe("an RPC URL the provider refuses", () => {
  it("drops the previous provider and still clears the startup loader", async () => {
    const account = `Q${"a".repeat(128)}`;
    const customChain = {
      ...DEFAULT_BLOCKCHAIN,
      chainId: "0x5",
      isCustomChain: true,
    };
    vi.spyOn(StorageUtil, "getActiveBlockChain")
      .mockResolvedValueOnce({
        ...customChain,
        defaultRpcUrl: "https://rpc.example",
      })
      .mockResolvedValueOnce({
        ...customChain,
        defaultRpcUrl: "https://user:secret@rpc.example",
      });
    let storedAccounts: string[] = [];
    vi.spyOn(StorageUtil, "getAllAccounts").mockImplementation(() =>
      Promise.resolve(storedAccounts),
    );
    vi.spyOn(StorageUtil, "getActiveAccount").mockResolvedValue(account);
    vi.spyOn(StorageUtil, "clearActiveAccount").mockResolvedValue();
    vi.spyOn(QrlStore.prototype, "startBalancePolling").mockImplementation(
      () => undefined,
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const initializeSpy = vi.spyOn(QrlStore.prototype, "initializeBlockchain");
    initializeSpy.mockResolvedValue();
    const store = new QrlStore();
    initializeSpy.mockRestore();

    await QrlStore.prototype.initializeBlockchain.call(store);
    expect(store.qrlInstance).toBeDefined();
    storedAccounts = [account];

    // @theqrl/web3 2.0.0 refuses to build a provider for this URL.
    await expect(
      QrlStore.prototype.initializeBlockchain.call(store),
    ).resolves.toBeUndefined();
    expect(store.qrlConnection.blockchain.defaultRpcUrl).toBe(
      "https://user:secret@rpc.example",
    );
    expect(store.qrlInstance).toBeUndefined();
    expect(store.initProgress.active).toBe(false);
    expect(store.qrlConnection.isConnected).toBe(false);
    expect(store.qrlConnection.isLoading).toBe(false);
    expect(store.qrlAccounts.accounts.map((a) => a.accountAddress)).toEqual([
      account,
    ]);
    expect(store.activeAccount.accountAddress).toBe(account);
    expect(logged).toHaveBeenCalledWith(
      "[initializeBlockchain] Cannot use the RPC URL:",
      expect.anything(),
    );
    expect(String(logged.mock.calls[0]?.[1])).not.toContain("secret");
  });
});
