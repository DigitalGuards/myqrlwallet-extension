import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import browser from "webextension-polyfill";
import type StorageUtil from "@/utilities/storageUtil";
import type {
  fetchOnChainHistory,
  OnChainHistoryPage,
} from "@/services/onChainHistory";

const mockedBrowser = vi.mocked(browser, true);
import type { TransactionHistoryEntry } from "@/types/transactionHistory";

const {
  mockGetTransactionHistory,
  mockSetTransactionHistoryEntry,
  mockClearTransactionHistory,
  mockUpdateTransactionHistoryEntry,
} = vi.hoisted(() => ({
  mockGetTransactionHistory: vi
    .fn<typeof StorageUtil.getTransactionHistory>()
    .mockResolvedValue([]),
  mockSetTransactionHistoryEntry: vi
    .fn<typeof StorageUtil.setTransactionHistoryEntry>()
    .mockResolvedValue(undefined),
  mockClearTransactionHistory: vi
    .fn<typeof StorageUtil.clearTransactionHistory>()
    .mockResolvedValue(undefined),
  mockUpdateTransactionHistoryEntry: vi
    .fn<typeof StorageUtil.updateTransactionHistoryEntry>()
    .mockResolvedValue(undefined),
}));

vi.mock("@/utilities/storageUtil", () => ({
  __esModule: true,
  default: {
    getTransactionHistory: mockGetTransactionHistory,
    setTransactionHistoryEntry: mockSetTransactionHistoryEntry,
    clearTransactionHistory: mockClearTransactionHistory,
    updateTransactionHistoryEntry: mockUpdateTransactionHistoryEntry,
  },
}));

const { mockFetchOnChainHistory } = vi.hoisted(() => ({
  mockFetchOnChainHistory: vi
    .fn<typeof fetchOnChainHistory>()
    .mockResolvedValue({ entries: [], totalCount: 0, failed: false }),
}));

vi.mock("@/services/onChainHistory", () => ({
  __esModule: true,
  ON_CHAIN_PAGE_SIZE: 10,
  fetchOnChainHistory: mockFetchOnChainHistory,
}));

const makeSampleEntry = (
  overrides: Partial<TransactionHistoryEntry> = {},
): TransactionHistoryEntry => ({
  id: "0xtxhash1",
  from: "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
  to: "Q20fB08fF1f1376A14C055E9F56df80563E16722b",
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
  timestamp: Date.now(),
  chainId: "0x1",
  ...overrides,
});

// An entry as storage holds it from a version before the QRC-20 rename: the
// flag under its earlier name only.
const toEarlierStored = (entry: TransactionHistoryEntry) => {
  const { isQrc20Token, ...rest } = entry;
  return { ...rest, isZrc20Token: isQrc20Token };
};

describe("TransactionHistoryStore", () => {
  // Dynamic import so mocks are in place
  let TransactionHistoryStore: typeof import("@/stores/transactionHistoryStore").default;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetTransactionHistory.mockResolvedValue([]);
    const module = await import("@/stores/transactionHistoryStore");
    TransactionHistoryStore = module.default;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should initialize with empty state", () => {
    const store = new TransactionHistoryStore();
    expect(store.transactions).toEqual([]);
    expect(store.isLoading).toBe(false);
    expect(store.filter).toBe("all");
    expect(store.filteredTransactions).toEqual([]);
    expect(store.pendingTransactions).toEqual([]);
  });

  it.each(["unknown", "failed"] as const)(
    "recovers %s state after an observation timeout and later verified receipt",
    async (pendingStatus) => {
      const entry = makeSampleEntry({
        pendingStatus,
        status: false,
        blockNumber: "",
      });
      const getReceipt = vi
        .fn()
        .mockRejectedValueOnce(new Error("RPC unavailable"))
        .mockResolvedValueOnce({
          transactionHash: entry.transactionHash,
          status: 1n,
          blockNumber: 101n,
        });
      const store = new TransactionHistoryStore();
      store.transactions = [entry];
      mockGetTransactionHistory.mockResolvedValue([
        {
          ...entry,
          pendingStatus: "confirmed",
          status: true,
          blockNumber: "101",
        },
      ]);
      store.startPolling(entry.from, { getTransactionReceipt: getReceipt });
      await vi.advanceTimersByTimeAsync(10000);
      expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();
      expect(store.pendingTransactions).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(10000);
      expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
        entry.from,
        entry.transactionHash,
        expect.objectContaining({
          pendingStatus: "confirmed",
          receiptStatusVerified: true,
          blockNumber: "101",
        }),
      );
      expect(store.transactions[0].pendingStatus).toBe("confirmed");
      store.stopPolling();
    },
  );

  it.each([
    { transactionHash: "0xtxhash1", blockNumber: 101n },
    { transactionHash: "0xother", blockNumber: 101n, status: 1n },
  ])(
    "ignores incomplete or mismatched receipt evidence: %p",
    async (receipt) => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({ pendingStatus: "pending", blockNumber: "" }),
      ];
      store.startPolling("account", {
        getTransactionReceipt: vi.fn().mockResolvedValue(receipt),
      });
      await vi.advanceTimersByTimeAsync(10000);
      expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();
      store.stopPolling();
    },
  );

  it("merges authoritative same-chain explorer outcomes while preserving local amount metadata", () => {
    const store = new TransactionHistoryStore();
    store.transactions = [
      makeSampleEntry({
        pendingStatus: "failed",
        status: false,
        amount: "0.123456789012345678",
        blockNumber: "",
      }),
    ];
    const explorer = makeSampleEntry({
      pendingStatus: "confirmed",
      status: true,
      amount: "0",
      paidFeesQrl: "0.00001",
      receiptStatusVerified: true,
    });
    store.onChainTransactions = [{ ...explorer, chainId: "0x2" }];
    expect(store.mergedTransactions[0].pendingStatus).toBe("failed");
    store.onChainTransactions = [{ ...explorer, receiptStatusVerified: false }];
    expect(store.mergedTransactions[0].pendingStatus).toBe("failed");
    store.onChainTransactions = [explorer];
    expect(store.mergedTransactions[0]).toMatchObject({
      pendingStatus: "confirmed",
      amount: "0.123456789012345678",
      paidFeesQrl: "0.00001",
    });
  });

  it("retains a known local exact fee when verified explorer status has no fee", () => {
    const store = new TransactionHistoryStore();
    store.transactions = [
      makeSampleEntry({
        pendingStatus: "unknown",
        paidFeesQrl: "0.000000000000000123",
      }),
    ];
    store.onChainTransactions = [
      makeSampleEntry({
        pendingStatus: "confirmed",
        receiptStatusVerified: true,
        paidFeesQrl: undefined,
      }),
    ];
    expect(store.mergedTransactions[0]).toMatchObject({
      pendingStatus: "confirmed",
      paidFeesQrl: "0.000000000000000123",
    });
  });

  it("should load history from storage", async () => {
    const entries = [
      makeSampleEntry(),
      makeSampleEntry({ id: "0xtxhash2", transactionHash: "0xtxhash2" }),
    ];
    // Storage from before the QRC-20 rename holds the flag under its earlier
    // name; the store shows it under the current one.
    mockGetTransactionHistory.mockResolvedValue(entries.map(toEarlierStored));

    const store = new TransactionHistoryStore();
    await store.loadHistory("Q20B714091cF2a62DADda2847803e3f1B9D2D3779");

    expect(mockGetTransactionHistory).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
    );
    expect(store.transactions).toEqual(entries);
    expect(store.isLoading).toBe(false);
  });

  it("loads a pending token transfer stored under the earlier flag name as a token transfer", async () => {
    // Speed Up and Cancel rebuild the replacement from these entries.
    const pending = makeSampleEntry({
      id: "0xpendingtoken",
      transactionHash: "0xpendingtoken",
      pendingStatus: "pending",
      blockNumber: "",
      isQrc20Token: true,
      tokenContractAddress: "Q20fB08fF1f1376A14C055E9F56df80563E16722b",
    });
    mockGetTransactionHistory.mockResolvedValue([toEarlierStored(pending)]);

    const store = new TransactionHistoryStore();
    await store.loadHistory("Q20B714091cF2a62DADda2847803e3f1B9D2D3779");

    expect(store.transactions).toEqual([pending]);
    expect(store.transactions[0].isQrc20Token).toBe(true);
    expect(store.pendingTransactions).toEqual([pending]);
  });

  it("should add transaction and reload", async () => {
    const entry = makeSampleEntry();
    mockGetTransactionHistory.mockResolvedValue([entry]);

    const store = new TransactionHistoryStore();
    await store.addTransaction(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      entry,
    );

    expect(mockSetTransactionHistoryEntry).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      entry,
    );
    expect(mockGetTransactionHistory).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
    );
    expect(store.transactions).toEqual([entry]);
  });

  it("should set filter", () => {
    const store = new TransactionHistoryStore();
    store.setFilter("native");
    expect(store.filter).toBe("native");
    store.setFilter("qrc20");
    expect(store.filter).toBe("qrc20");
    store.setFilter("all");
    expect(store.filter).toBe("all");
  });

  it("should return filtered transactions for native filter", () => {
    const store = new TransactionHistoryStore();
    const nativeEntry = makeSampleEntry({ isQrc20Token: false });
    const qrc20Entry = makeSampleEntry({
      id: "0xtxhash2",
      transactionHash: "0xtxhash2",
      isQrc20Token: true,
      tokenSymbol: "TST",
    });

    // Manually set transactions since we're testing the computed property
    store.transactions = [nativeEntry, qrc20Entry];

    store.setFilter("native");
    expect(store.filteredTransactions).toEqual([nativeEntry]);

    store.setFilter("qrc20");
    expect(store.filteredTransactions).toEqual([qrc20Entry]);

    store.setFilter("all");
    expect(store.filteredTransactions).toEqual([nativeEntry, qrc20Entry]);
  });

  it("should clear history", async () => {
    const store = new TransactionHistoryStore();
    store.transactions = [makeSampleEntry()];

    await store.clearHistory("Q20B714091cF2a62DADda2847803e3f1B9D2D3779");

    expect(mockClearTransactionHistory).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
    );
    expect(store.transactions).toEqual([]);
  });

  it("should handle storage errors gracefully in loadHistory", async () => {
    mockGetTransactionHistory.mockRejectedValue(new Error("Storage error"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const store = new TransactionHistoryStore();
    await store.loadHistory("Q20B714091cF2a62DADda2847803e3f1B9D2D3779");

    expect(store.transactions).toEqual([]);
    expect(store.isLoading).toBe(false);
    expect(consoleSpy).toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  // ── pendingTransactions computed ──

  it("should return only pending transactions from pendingTransactions", () => {
    const store = new TransactionHistoryStore();
    const pending = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xpending",
    });
    const confirmed = makeSampleEntry({
      pendingStatus: "confirmed",
      transactionHash: "0xconfirmed",
    });
    const failed = makeSampleEntry({
      pendingStatus: "failed",
      transactionHash: "0xfailed",
    });

    store.transactions = [pending, confirmed, failed];

    expect(store.pendingTransactions).toEqual([pending]);
  });

  it("leaves pending entries of the previous test network out of the receipt poll", () => {
    const store = new TransactionHistoryStore();
    const current = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: `0x${"ab".repeat(64)}`,
      chainId: "0x7e7e",
    });
    const previous = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: `0x${"cd".repeat(32)}`,
      chainId: "0x301825",
    });

    store.transactions = [current, previous];

    expect(store.pendingTransactions).toEqual([current]);
    // The entry itself stays in the list.
    expect(store.transactions).toContainEqual(previous);
  });

  it("leaves pending entries of the 1.4.8 test network out of the receipt poll", () => {
    // Chain 3151910 (512-bit hashes) was the current network in 1.4.8. Its
    // hashes have the same length as the RC1 Testnet's, so only the chain
    // id keeps the entry out of the poll.
    const store = new TransactionHistoryStore();
    const current = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: `0x${"ab".repeat(64)}`,
      chainId: "0x7e7e",
    });
    const from148 = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: `0x${"ef".repeat(64)}`,
      chainId: "0x301826",
    });
    const from148Upper = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: `0x${"12".repeat(64)}`,
      chainId: "0X301826",
    });

    store.transactions = [from148, current, from148Upper];

    expect(store.pendingTransactions).toEqual([current]);
    expect(store.transactions).toContainEqual(from148);
    expect(store.transactions).toContainEqual(from148Upper);
  });

  // ── updateTransaction ──

  it("should call updateTransactionHistoryEntry and reload", async () => {
    const entry = makeSampleEntry({ pendingStatus: "pending" });
    mockGetTransactionHistory.mockResolvedValue([
      { ...entry, pendingStatus: "confirmed", status: true },
    ]);

    const store = new TransactionHistoryStore();
    await store.updateTransaction(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      "0xtxhash1",
      { pendingStatus: "confirmed", status: true },
    );

    expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      "0xtxhash1",
      { pendingStatus: "confirmed", status: true },
    );
    expect(mockGetTransactionHistory).toHaveBeenCalled();
  });

  // ── startPolling / stopPolling ──

  it("should start polling and update confirmed tx on receipt", async () => {
    const pendingEntry = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xpending1",
    });

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn().mockResolvedValue({
        transactionHash: "0xpending1",
        status: BigInt(1),
        blockNumber: BigInt(200),
        gasUsed: BigInt(21000),
        effectiveGasPrice: BigInt(2000000000),
      }),
    };

    const store = new TransactionHistoryStore();
    store.transactions = [pendingEntry];

    // After updateTransaction is called, return confirmed entry
    mockGetTransactionHistory.mockResolvedValue([
      { ...pendingEntry, pendingStatus: "confirmed", status: true },
    ]);

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    // Advance timer to trigger polling
    vi.advanceTimersByTime(10000);

    // Wait for async operations
    await vi.advanceTimersByTimeAsync(0);

    expect(mockQrlInstance.getTransactionReceipt).toHaveBeenCalledWith(
      "0xpending1",
    );
    expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      "0xpending1",
      expect.objectContaining({
        pendingStatus: "confirmed",
        status: true,
      }),
    );

    store.stopPolling();
  });

  it("sends the rolled-back flag when a polled contract call reverts", async () => {
    const pendingCall = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xcall1",
      data: "0x1234abcd",
    });
    const mockQrlInstance = {
      getTransactionReceipt: vi.fn().mockResolvedValue({
        transactionHash: "0xcall1",
        status: BigInt(0),
        blockNumber: BigInt(200),
        gasUsed: BigInt(21000),
        effectiveGasPrice: BigInt(2000000000),
      }),
    };
    const store = new TransactionHistoryStore();
    store.transactions = [pendingCall];
    mockGetTransactionHistory.mockResolvedValue([pendingCall]);
    mockedBrowser.runtime.sendMessage.mockClear();

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );
    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    const { calls } = mockedBrowser.runtime.sendMessage.mock;
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toMatchObject({
      data: { status: "failed", rolledBackContractCall: true },
    });
    store.stopPolling();
  });

  it("skips the notification, but still refreshes the entry, when it was already confirmed out-of-band", async () => {
    // Mirrors dAppTransactionWatcher.ts's own guard against the mirror-image
    // race: the service worker's dApp-transaction watcher can confirm a
    // hash between this interval starting and this tick running, using
    // this store's own stale `this.transactions` snapshot. A second
    // SEND_TX_NOTIFICATION for the same outcome must not fire.
    const pendingEntry = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xalreadyconfirmed",
    });

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn().mockResolvedValue({
        transactionHash: "0xalreadyconfirmed",
        status: BigInt(1),
        blockNumber: BigInt(200),
        gasUsed: BigInt(21000),
        effectiveGasPrice: BigInt(2000000000),
      }),
    };

    const store = new TransactionHistoryStore();
    store.transactions = [pendingEntry];

    // Storage already shows this hash as confirmed by the time this tick
    // reads it, e.g. the watcher got there first.
    mockGetTransactionHistory.mockResolvedValue([
      { ...pendingEntry, pendingStatus: "confirmed", status: true },
    ]);
    mockedBrowser.runtime.sendMessage.mockClear();

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      "0xalreadyconfirmed",
      expect.objectContaining({ pendingStatus: "confirmed" }),
    );
    expect(mockedBrowser.runtime.sendMessage.mock.calls).toHaveLength(0);

    store.stopPolling();
  });

  it("should mark failed tx when receipt status is explicitly zero", async () => {
    const pendingEntry = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xpending2",
    });

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn().mockResolvedValue({
        transactionHash: "0xpending2",
        status: BigInt(0),
        blockNumber: BigInt(200),
        gasUsed: BigInt(21000),
        effectiveGasPrice: BigInt(1000000000),
      }),
    };

    const store = new TransactionHistoryStore();
    store.transactions = [pendingEntry];

    mockGetTransactionHistory.mockResolvedValue([
      { ...pendingEntry, pendingStatus: "failed", status: false },
    ]);

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      "0xpending2",
      expect.objectContaining({
        pendingStatus: "failed",
        status: false,
      }),
    );

    store.stopPolling();
  });

  it("should skip tx when receipt is undefined (still pending)", async () => {
    const pendingEntry = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xstillpending",
    });

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn().mockResolvedValue(undefined),
    };

    const store = new TransactionHistoryStore();
    store.transactions = [pendingEntry];

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    expect(mockQrlInstance.getTransactionReceipt).toHaveBeenCalledWith(
      "0xstillpending",
    );
    expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();

    store.stopPolling();
  });

  it("should stop polling when no more pending transactions", async () => {
    const confirmedEntry = makeSampleEntry({ pendingStatus: "confirmed" });

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn(),
    };

    const store = new TransactionHistoryStore();
    store.transactions = [confirmedEntry];

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    // Should not have called getTransactionReceipt since no pending txs
    expect(mockQrlInstance.getTransactionReceipt).not.toHaveBeenCalled();
  });

  it("should handle polling errors gracefully", async () => {
    const pendingEntry = makeSampleEntry({
      pendingStatus: "pending",
      transactionHash: "0xerror",
    });

    const mockQrlInstance = {
      getTransactionReceipt: vi
        .fn()
        .mockRejectedValue(new Error("Network error")),
    };

    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const store = new TransactionHistoryStore();
    store.transactions = [pendingEntry];

    store.startPolling(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    expect(consoleSpy).toHaveBeenCalledWith(
      "Polling error for 0xerror:",
      expect.any(Error),
    );

    consoleSpy.mockRestore();
    store.stopPolling();
  });

  it("should stop previous polling when startPolling is called again", () => {
    const mockQrlInstance = {
      getTransactionReceipt: vi.fn(),
    };

    const store = new TransactionHistoryStore();
    store.transactions = [makeSampleEntry({ pendingStatus: "pending" })];

    store.startPolling("account1", mockQrlInstance);
    store.startPolling("account2", mockQrlInstance);

    // stopPolling should clear the interval
    store.stopPolling();
  });

  it("stopPolling should be a no-op when not polling", () => {
    const store = new TransactionHistoryStore();
    // Should not throw
    store.stopPolling();
  });

  it("should auto-start polling when loadHistory finds pending txs", async () => {
    const pendingEntry = makeSampleEntry({ pendingStatus: "pending" });
    mockGetTransactionHistory.mockResolvedValue([pendingEntry]);

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn().mockResolvedValue(undefined),
    };

    const store = new TransactionHistoryStore();
    await store.loadHistory(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    // Advance timer to verify polling was started
    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    expect(mockQrlInstance.getTransactionReceipt).toHaveBeenCalled();

    store.stopPolling();
  });

  it("should not start polling when loadHistory has no pending txs", async () => {
    const confirmedEntry = makeSampleEntry({ pendingStatus: "confirmed" });
    mockGetTransactionHistory.mockResolvedValue([confirmedEntry]);

    const mockQrlInstance = {
      getTransactionReceipt: vi.fn(),
    };

    const store = new TransactionHistoryStore();
    await store.loadHistory(
      "Q20B714091cF2a62DADda2847803e3f1B9D2D3779",
      mockQrlInstance,
    );

    vi.advanceTimersByTime(10000);
    await vi.advanceTimersByTimeAsync(0);

    expect(mockQrlInstance.getTransactionReceipt).not.toHaveBeenCalled();
  });

  it("should not start polling when no qrlInstance provided", async () => {
    const pendingEntry = makeSampleEntry({ pendingStatus: "pending" });
    mockGetTransactionHistory.mockResolvedValue([pendingEntry]);

    const store = new TransactionHistoryStore();
    await store.loadHistory("Q20B714091cF2a62DADda2847803e3f1B9D2D3779");

    // No qrlInstance, so no polling should start
    expect(store.pendingTransactions).toEqual([pendingEntry]);
  });

  describe("on-chain history", () => {
    const ADDRESS = "Q20B714091cF2a62DADda2847803e3f1B9D2D3779";
    const CHAIN = "0x539";

    beforeEach(() => {
      mockFetchOnChainHistory.mockResolvedValue({
        entries: [],
        totalCount: 0,
        failed: false,
      });
    });

    it("should merge explorer entries with local ones, local wins on hash collision", async () => {
      const local = makeSampleEntry({
        id: "0xAAA",
        transactionHash: "0xAAA",
        tokenSymbol: "TST",
        timestamp: 2000,
      });
      const duplicate = makeSampleEntry({
        id: "0xaaa",
        transactionHash: "0xaaa",
        timestamp: 2000,
      });
      const explorerOnly = makeSampleEntry({
        id: "0xbbb",
        transactionHash: "0xbbb",
        timestamp: 3000,
      });
      mockGetTransactionHistory.mockResolvedValue([local]);
      mockFetchOnChainHistory.mockResolvedValue({
        entries: [duplicate, explorerOnly],
        totalCount: 2,
        failed: false,
      });

      const store = new TransactionHistoryStore();
      await store.loadHistory(ADDRESS);
      await store.loadOnChainHistory(ADDRESS, CHAIN);

      expect(mockFetchOnChainHistory).toHaveBeenCalledWith(ADDRESS, CHAIN, 1);
      const merged = store.mergedTransactions;
      expect(merged.map((tx) => tx.transactionHash)).toEqual([
        "0xbbb",
        "0xAAA",
      ]);
      expect(merged[1].tokenSymbol).toBe("TST");
      expect(store.filteredTransactions).toEqual(merged);
      expect(store.isLoadingOnChain).toBe(false);
    });

    it("should page with loadMoreOnChain, dedupe, and stop on a short page", async () => {
      const page1 = [
        makeSampleEntry({ id: "0x1", transactionHash: "0x1", timestamp: 3 }),
        makeSampleEntry({ id: "0x2", transactionHash: "0x2", timestamp: 2 }),
      ];
      mockFetchOnChainHistory.mockResolvedValue({
        entries: page1,
        totalCount: 3,
        failed: false,
      });

      const store = new TransactionHistoryStore();
      await store.loadOnChainHistory(ADDRESS, CHAIN);
      expect(store.hasMoreOnChain).toBe(true);

      // Page 2 overlaps page 1 (chain grew) and comes back short.
      mockFetchOnChainHistory.mockResolvedValue({
        entries: [
          makeSampleEntry({ id: "0x2", transactionHash: "0x2", timestamp: 2 }),
          makeSampleEntry({ id: "0x3", transactionHash: "0x3", timestamp: 1 }),
        ],
        totalCount: 3,
        failed: false,
      });
      await store.loadMoreOnChain(ADDRESS, CHAIN);

      expect(mockFetchOnChainHistory).toHaveBeenLastCalledWith(
        ADDRESS,
        CHAIN,
        2,
      );
      expect(store.onChainTransactions.map((tx) => tx.transactionHash)).toEqual(
        ["0x1", "0x2", "0x3"],
      );
      expect(store.hasMoreOnChain).toBe(false);
    });

    it("should keep internal entries that share a hash with a local send", async () => {
      // The HTLC-claim shape: this wallet sent the outer 0-value call, so
      // it exists locally; the payout comes back as an internal entry with
      // the same hash and must NOT be deduped away.
      const localClaim = makeSampleEntry({
        id: "0xclaim",
        transactionHash: "0xclaim",
        amount: 0,
        timestamp: 1000,
      });
      const internalPayout = makeSampleEntry({
        id: "0xclaim-internal-1",
        transactionHash: "0xclaim",
        amount: 43.05396,
        isInternal: true,
        timestamp: 1000,
      });
      mockGetTransactionHistory.mockResolvedValue([localClaim]);
      mockFetchOnChainHistory.mockResolvedValue({
        entries: [internalPayout],
        totalCount: 1,
        failed: false,
      });

      const store = new TransactionHistoryStore();
      await store.loadHistory(ADDRESS);
      await store.loadOnChainHistory(ADDRESS, CHAIN);

      const merged = store.mergedTransactions;
      expect(merged).toHaveLength(2);
      // Same block timestamp: the payout is the effect of the call, so it
      // must render as the newer item, above the outer send.
      expect(merged.map((tx) => tx.id)).toEqual([
        "0xclaim-internal-1",
        "0xclaim",
      ]);
    });

    it("should dedupe pages by id so internal entries survive next to their outer tx", async () => {
      const outer = makeSampleEntry({
        id: "0xswap",
        transactionHash: "0xswap",
        timestamp: 2,
      });
      const internal = makeSampleEntry({
        id: "0xswap-internal-1",
        transactionHash: "0xswap",
        amount: 43.05396,
        isInternal: true,
        timestamp: 2,
      });
      mockFetchOnChainHistory.mockResolvedValue({
        entries: [outer, internal],
        totalCount: 12,
        failed: false,
      });

      const store = new TransactionHistoryStore();
      await store.loadOnChainHistory(ADDRESS, CHAIN);
      expect(store.onChainTransactions).toHaveLength(2);

      // Page 2 re-serves both rows (chain grew); neither may duplicate.
      await store.loadMoreOnChain(ADDRESS, CHAIN);
      expect(store.onChainTransactions.map((tx) => tx.id)).toEqual([
        "0xswap",
        "0xswap-internal-1",
      ]);
    });

    it("should ignore a stale response after the account switches", async () => {
      let resolveFirst: (value: OnChainHistoryPage) => void = () => {};
      const firstCall = new Promise<OnChainHistoryPage>((resolve) => {
        resolveFirst = resolve;
      });
      mockFetchOnChainHistory.mockReturnValueOnce(firstCall);

      const store = new TransactionHistoryStore();
      const first = store.loadOnChainHistory("Qold", CHAIN);

      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [makeSampleEntry({ id: "0xnew", transactionHash: "0xnew" })],
        totalCount: 1,
        failed: false,
      });
      await store.loadOnChainHistory("Qnew", CHAIN);

      resolveFirst({
        entries: [makeSampleEntry({ id: "0xold", transactionHash: "0xold" })],
        totalCount: 1,
        failed: false,
      });
      await first;

      expect(store.onChainTransactions.map((tx) => tx.transactionHash)).toEqual(
        ["0xnew"],
      );
    });
  });
  describe("local history account isolation", () => {
    it("clears the previous account's entries before the new read lands", async () => {
      const store = new TransactionHistoryStore();
      mockGetTransactionHistory.mockResolvedValueOnce([
        makeSampleEntry({ id: "0xa", transactionHash: "0xa" }),
      ]);
      await store.loadHistory("Qaccounta");
      expect(store.transactions.map((tx) => tx.id)).toEqual(["0xa"]);

      let resolveSecond: (value: TransactionHistoryEntry[]) => void = () => {};
      mockGetTransactionHistory.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecond = resolve;
        }),
      );
      const second = store.loadHistory("Qaccountb");
      // Account A's rows must not sit under account B while B loads.
      expect(store.transactions).toEqual([]);

      resolveSecond([makeSampleEntry({ id: "0xb", transactionHash: "0xb" })]);
      await second;
      expect(store.transactions.map((tx) => tx.id)).toEqual(["0xb"]);
    });

    it("ignores a slow read for a previously active account", async () => {
      const store = new TransactionHistoryStore();
      let resolveFirst: (value: TransactionHistoryEntry[]) => void = () => {};
      mockGetTransactionHistory.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      );
      const first = store.loadHistory("Qaccounta");

      mockGetTransactionHistory.mockResolvedValueOnce([
        makeSampleEntry({ id: "0xb", transactionHash: "0xb" }),
      ]);
      await store.loadHistory("Qaccountb");

      resolveFirst([makeSampleEntry({ id: "0xa", transactionHash: "0xa" })]);
      await first;

      expect(store.transactions.map((tx) => tx.id)).toEqual(["0xb"]);
      expect(store.isLoading).toBe(false);
    });
  });

  describe("background reloads", () => {
    it("does not toggle isLoading when the poller re-reads storage", async () => {
      const store = new TransactionHistoryStore();
      const entry = makeSampleEntry({ id: "0xa", transactionHash: "0xa" });
      mockGetTransactionHistory.mockResolvedValue([entry]);
      await store.loadHistory("Qaccounta");

      const loadingStates: boolean[] = [];
      let resolveRead: (value: TransactionHistoryEntry[]) => void = () => {};
      mockGetTransactionHistory.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
      );
      // The receipt poller updates an entry every ten seconds while a
      // transaction is pending. Toggling isLoading there swapped the whole
      // list for a spinner on every tick.
      const update = store.updateTransaction("Qaccounta", "0xa", {
        pendingStatus: "confirmed",
      });
      loadingStates.push(store.isLoading);
      resolveRead([{ ...entry, pendingStatus: "confirmed" }]);
      await update;
      loadingStates.push(store.isLoading);

      expect(loadingStates).toEqual([false, false]);
      expect(store.transactions).toHaveLength(1);
    });

    it("still reports loading for a read the user is waiting on", async () => {
      const store = new TransactionHistoryStore();
      let resolveRead: (value: TransactionHistoryEntry[]) => void = () => {};
      mockGetTransactionHistory.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
      );
      const load = store.loadHistory("Qaccounta");
      expect(store.isLoading).toBe(true);
      resolveRead([]);
      await load;
      expect(store.isLoading).toBe(false);
    });
  });

  describe("explorer failures", () => {
    const ADDRESS = "Q20B714091cF2a62DADda2847803e3f1B9D2D3779";
    const CHAIN = "0x539";

    it("flags an unreachable explorer", async () => {
      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [],
        totalCount: 0,
        failed: true,
      });
      const store = new TransactionHistoryStore();
      await store.loadOnChainHistory(ADDRESS, CHAIN);

      expect(store.onChainFailed).toBe(true);
      expect(store.onChainTransactions).toEqual([]);
    });

    it("clears the flag once the explorer answers again", async () => {
      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [],
        totalCount: 0,
        failed: true,
      });
      const store = new TransactionHistoryStore();
      await store.loadOnChainHistory(ADDRESS, CHAIN);
      expect(store.onChainFailed).toBe(true);

      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [makeSampleEntry({ id: "0xok", transactionHash: "0xok" })],
        totalCount: 1,
        failed: false,
      });
      await store.loadOnChainHistory(ADDRESS, CHAIN);
      expect(store.onChainFailed).toBe(false);
      expect(store.onChainTransactions).toHaveLength(1);
    });

    it("leaves page zero after a failed first page so the screen offers a retry", async () => {
      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [],
        totalCount: 0,
        failed: true,
      });
      const store = new TransactionHistoryStore();
      await store.loadOnChainHistory(ADDRESS, CHAIN);

      expect(store.onChainFailed).toBe(true);
      expect(store.onChainPage).toBe(0);
    });

    it("keeps the loaded page when a Load More call fails", async () => {
      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [makeSampleEntry({ id: "0xone", transactionHash: "0xone" })],
        totalCount: 5,
        failed: false,
      });
      const store = new TransactionHistoryStore();
      await store.loadOnChainHistory(ADDRESS, CHAIN);

      mockFetchOnChainHistory.mockResolvedValueOnce({
        entries: [],
        totalCount: 0,
        failed: true,
      });
      await store.loadMoreOnChain(ADDRESS, CHAIN);

      expect(store.onChainFailed).toBe(true);
      expect(store.onChainTransactions).toHaveLength(1);
      expect(store.onChainPage).toBe(1);
    });
  });

  describe("replacement reconciliation", () => {
    const ACCOUNT = "Q20B714091cF2a62DADda2847803e3f1B9D2D3779";

    it("settles an original whose same-nonce replacement already confirmed", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
        }),
        makeSampleEntry({
          id: "0xreplacement",
          transactionHash: "0xreplacement",
          pendingStatus: "confirmed",
          receiptStatusVerified: true,
          nonce: 7,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
        ACCOUNT,
        "0xoriginal",
        {
          pendingStatus: "replaced",
          replacementTransactionHash: "0xreplacement",
          replacedByAction: "speed-up",
        },
      );
    });

    it("leaves a pending entry alone when the same nonce confirmed on another chain", async () => {
      // Nonces start over on the new test network.
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xprevious",
          transactionHash: "0xprevious",
          chainId: "0x301825",
          pendingStatus: "pending",
          nonce: 3,
        }),
        makeSampleEntry({
          id: "0xcurrent",
          transactionHash: "0xcurrent",
          chainId: "0x7e7e",
          pendingStatus: "confirmed",
          receiptStatusVerified: true,
          nonce: 3,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();
    });

    it("settles an original whose replacement was mined and reverted", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
        }),
        // Mined and reverted. The nonce is spent either way, so the
        // original can never be mined.
        makeSampleEntry({
          id: "0xreplacement",
          transactionHash: "0xreplacement",
          pendingStatus: "failed",
          receiptStatusVerified: true,
          blockNumber: "4211",
          status: false,
          nonce: 7,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
        ACCOUNT,
        "0xoriginal",
        expect.objectContaining({
          pendingStatus: "replaced",
          replacementTransactionHash: "0xreplacement",
        }),
      );
    });

    it("ignores a same-nonce failure that never reached a block", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
        }),
        // Rejected at submission: no block, so no nonce was consumed.
        makeSampleEntry({
          id: "0xrejected",
          transactionHash: "0xrejected",
          pendingStatus: "failed",
          receiptStatusVerified: true,
          blockNumber: "",
          submissionRejected: true,
          nonce: 7,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();
    });

    it("reports a zero-value self-send replacement as a cancellation", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
        }),
        makeSampleEntry({
          id: "0xcancel",
          transactionHash: "0xcancel",
          from: ACCOUNT,
          to: ACCOUNT,
          amount: 0,
          tokenContractAddress: "",
          pendingStatus: "confirmed",
          receiptStatusVerified: true,
          nonce: 7,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
        ACCOUNT,
        "0xoriginal",
        {
          pendingStatus: "cancelled",
          replacementTransactionHash: "0xcancel",
          replacedByAction: "cancel",
        },
      );
    });

    it("keeps an action the replacement flow already recorded", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
          replacedByAction: "cancel",
        }),
        // Shaped like a speed-up, but the flow that signed it already said
        // what it was.
        makeSampleEntry({
          id: "0xreplacement",
          transactionHash: "0xreplacement",
          pendingStatus: "confirmed",
          receiptStatusVerified: true,
          nonce: 7,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).toHaveBeenCalledWith(
        ACCOUNT,
        "0xoriginal",
        expect.objectContaining({
          pendingStatus: "cancelled",
          replacedByAction: "cancel",
        }),
      );
    });

    it("leaves a pending transaction alone while nothing with its nonce has confirmed", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
        }),
        makeSampleEntry({
          id: "0xreplacement",
          transactionHash: "0xreplacement",
          pendingStatus: "pending",
          nonce: 7,
        }),
        makeSampleEntry({
          id: "0xother",
          transactionHash: "0xother",
          pendingStatus: "confirmed",
          receiptStatusVerified: true,
          nonce: 8,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();
    });

    it("does not settle a transaction against an unverified confirmation", async () => {
      const store = new TransactionHistoryStore();
      store.transactions = [
        makeSampleEntry({
          id: "0xoriginal",
          transactionHash: "0xoriginal",
          pendingStatus: "pending",
          nonce: 7,
        }),
        makeSampleEntry({
          id: "0xreplacement",
          transactionHash: "0xreplacement",
          pendingStatus: "confirmed",
          receiptStatusVerified: false,
          nonce: 7,
        }),
      ];

      await store.reconcileReplacedTransactions(ACCOUNT);

      expect(mockUpdateTransactionHistoryEntry).not.toHaveBeenCalled();
    });
  });
});
