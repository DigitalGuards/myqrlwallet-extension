import { isRolledBackContractCall } from "@/functions/contractCallEntry";
import { historyEntryView } from "@/utilities/storageViews";
import { LOCK_MANAGER_MESSAGES } from "@/scripts/lockManager/lockManager";
import {
  fetchOnChainHistory,
  ON_CHAIN_PAGE_SIZE,
} from "@/services/onChainHistory";
import type {
  TokenFilter,
  TransactionHistoryEntry,
} from "@/types/transactionHistory";
import StorageUtil from "@/utilities/storageUtil";
import { LEGACY_V3_CHAIN_ID } from "@/configuration/releaseProfile";
import {
  needsReceipt,
  transactionFailureUpdate,
} from "@/functions/transactionOutcome";
import browser from "webextension-polyfill";
import {
  action,
  computed,
  makeAutoObservable,
  observable,
  runInAction,
} from "mobx";

/**
 * True once a transaction is known to have been included in a block,
 * whether it succeeded or reverted. Both outcomes consume the nonce, so
 * both supersede anything else still pending on that nonce. Requiring
 * "confirmed" alone left an original pending forever behind a replacement
 * that was mined and reverted.
 */
const reachedABlock = (entry: TransactionHistoryEntry): boolean => {
  if (entry.receiptStatusVerified !== true) return false;
  if (entry.pendingStatus === "confirmed") return true;
  return entry.pendingStatus === "failed" && !!entry.blockNumber;
};

/** A Cancel replacement is a zero-value send from the account to itself. */
const isCancellation = (
  entry: TransactionHistoryEntry,
  accountAddress: string,
): boolean => {
  const account = accountAddress.toLowerCase();
  return (
    entry.from.toLowerCase() === account &&
    entry.to.toLowerCase() === account &&
    !entry.tokenContractAddress &&
    Number(entry.amount) === 0
  );
};

type QrlInstance = {
  getTransactionReceipt: (txHash: string) => Promise<unknown>;
};

class TransactionHistoryStore {
  transactions: TransactionHistoryEntry[] = [];
  onChainTransactions: TransactionHistoryEntry[] = [];
  onChainTotal = 0;
  onChainPage = 0;
  isLoading = false;
  isLoadingOnChain = false;
  /** True when the explorer could not be reached for the current account,
   *  so the screen can say the list is local-only. An empty list would
   *  otherwise read as "this account has no history". */
  onChainFailed = false;
  filter: TokenFilter = "all";
  private pollingInterval: ReturnType<typeof setInterval> | null = null;
  /** Bumped per loadOnChainHistory call so a slow response for a
   *  previously-active account cannot land on the current one. */
  private onChainRequestId = 0;
  /** Same guard for the local-history read. */
  private localRequestId = 0;
  /** The account whose local entries are currently in `transactions`. */
  private loadedAccountAddress = "";

  constructor() {
    makeAutoObservable(this, {
      transactions: observable,
      onChainTransactions: observable,
      onChainTotal: observable,
      onChainPage: observable,
      isLoading: observable,
      isLoadingOnChain: observable,
      onChainFailed: observable,
      filter: observable,
      mergedTransactions: computed,
      filteredTransactions: computed,
      pendingTransactions: computed,
      hasMoreOnChain: computed,
      loadHistory: action.bound,
      loadOnChainHistory: action.bound,
      loadMoreOnChain: action.bound,
      addTransaction: action.bound,
      updateTransaction: action.bound,
      setFilter: action.bound,
      clearHistory: action.bound,
      startPolling: action.bound,
      stopPolling: action.bound,
      reconcileReplacedTransactions: action.bound,
    });
  }

  /** Local entries (pending metadata, token detail) joined with the
   *  explorer's view of the address. On hash collision the local entry
   *  wins: it knows token metadata and the pending lifecycle. Internal
   *  entries bypass that dedup: they share the outer transaction's hash
   *  but represent distinct value movement (e.g. a contract paying out
   *  inside a call this wallet sent). */
  get mergedTransactions(): TransactionHistoryEntry[] {
    const verified = new Map(
      this.onChainTransactions
        .filter((tx) => !tx.isInternal && tx.receiptStatusVerified)
        .map((tx) => [`${tx.chainId}:${tx.transactionHash.toLowerCase()}`, tx]),
    );
    const localHashes = new Set(
      this.transactions.map((tx) => tx.transactionHash.toLowerCase()),
    );
    return [
      ...this.transactions.map((tx) => {
        const receipt = verified.get(
          `${tx.chainId}:${tx.transactionHash.toLowerCase()}`,
        );
        if (!receipt) return tx;
        return {
          ...tx,
          status: receipt.status,
          pendingStatus: receipt.pendingStatus,
          blockNumber: receipt.blockNumber,
          paidFeesQrl: receipt.paidFeesQrl ?? tx.paidFeesQrl,
          receiptStatusVerified: true,
        };
      }),
      ...this.onChainTransactions.filter(
        (tx) =>
          tx.isInternal || !localHashes.has(tx.transactionHash.toLowerCase()),
      ),
    ].sort(
      // Newest first. An internal payout shares its block timestamp with
      // the outer call that produced it, so on a tie the internal entry
      // sorts as the newer item: it is the effect, the call is the cause.
      (a, b) =>
        b.timestamp - a.timestamp ||
        Number(b.isInternal ?? false) - Number(a.isInternal ?? false),
    );
  }

  get hasMoreOnChain(): boolean {
    return this.onChainTransactions.length < this.onChainTotal;
  }

  get filteredTransactions(): TransactionHistoryEntry[] {
    const merged = this.mergedTransactions;
    if (this.filter === "all") return merged;
    if (this.filter === "native")
      return merged.filter(
        (tx) => !tx.isQrc20Token && !tx.tokenContractAddress,
      );
    if (this.filter === "nft")
      return merged.filter(
        (tx) => !tx.isQrc20Token && !!tx.tokenContractAddress,
      );
    return merged.filter((tx) => tx.isQrc20Token);
  }

  /** Entries still waiting on a receipt. An entry from the previous test
   *  network (chain 3151909, 32-byte hashes) can never get one from the
   *  current network, so it stays out of the receipt poll. */
  get pendingTransactions(): TransactionHistoryEntry[] {
    return this.transactions.filter(
      (tx) =>
        needsReceipt(tx) && tx.chainId.toLowerCase() !== LEGACY_V3_CHAIN_ID,
    );
  }

  /**
   * Reads the locally stored entries for an account.
   *
   * `background` keeps isLoading untouched. The receipt poller re-reads
   * storage after every update, and toggling isLoading there replaced the
   * whole list with a spinner every ten seconds while a transaction was
   * pending. Only a read the user is waiting on reports loading.
   */
  async loadHistory(
    accountAddress: string,
    qrlInstance?: QrlInstance,
    options?: { background?: boolean },
  ) {
    const requestId = ++this.localRequestId;
    const background = options?.background === true;
    const isAccountChange =
      accountAddress.toLowerCase() !== this.loadedAccountAddress.toLowerCase();
    // Switching accounts clears first. Holding the previous account's rows
    // while the new read is in flight rendered account A's transactions
    // under account B, and a slow read for A could land after B's and stay.
    if (isAccountChange) {
      this.transactions = [];
      this.loadedAccountAddress = accountAddress;
    }
    if (!background) this.isLoading = true;
    try {
      const history = (
        await StorageUtil.getTransactionHistory(accountAddress)
      ).map(historyEntryView);
      if (requestId !== this.localRequestId) return;
      runInAction(() => {
        this.transactions = history;
      });
      if (qrlInstance && history.some(needsReceipt)) {
        this.startPolling(accountAddress, qrlInstance);
      }
    } catch (error) {
      console.error("Failed to load transaction history:", error);
    } finally {
      runInAction(() => {
        if (!background && requestId === this.localRequestId) {
          this.isLoading = false;
        }
      });
    }
  }

  async loadOnChainHistory(accountAddress: string, chainId: string) {
    const requestId = ++this.onChainRequestId;
    this.onChainTransactions = [];
    this.onChainTotal = 0;
    this.onChainPage = 0;
    this.onChainFailed = false;
    this.isLoadingOnChain = true;
    try {
      const { entries, totalCount, failed } = await fetchOnChainHistory(
        accountAddress,
        chainId,
        1,
      );
      runInAction(() => {
        if (requestId !== this.onChainRequestId) return;
        this.onChainTransactions = entries;
        this.onChainTotal = totalCount;
        // A failed first page leaves nothing loaded, so the screen can
        // tell a retry of page one from a retry of a later page.
        this.onChainPage = failed ? 0 : 1;
        this.onChainFailed = failed;
      });
    } finally {
      runInAction(() => {
        if (requestId === this.onChainRequestId) {
          this.isLoadingOnChain = false;
        }
      });
    }
  }

  async loadMoreOnChain(accountAddress: string, chainId: string) {
    if (this.isLoadingOnChain || !this.hasMoreOnChain) return;
    const requestId = this.onChainRequestId;
    const nextPage = this.onChainPage + 1;
    this.isLoadingOnChain = true;
    try {
      const { entries, totalCount, failed } = await fetchOnChainHistory(
        accountAddress,
        chainId,
        nextPage,
      );
      runInAction(() => {
        if (requestId !== this.onChainRequestId) return;
        this.onChainFailed = failed;
        if (failed) return;
        // Dedup by id, not hash: an internal entry shares its hash with
        // the outer transaction but is its own row (id carries the call
        // tree position).
        const seen = new Set(
          this.onChainTransactions.map((tx) => tx.id.toLowerCase()),
        );
        this.onChainTransactions = [
          ...this.onChainTransactions,
          ...entries.filter((tx) => !seen.has(tx.id.toLowerCase())),
        ];
        this.onChainPage = nextPage;
        // A short page means the explorer is exhausted regardless of what
        // the count says, so Load More can never spin forever.
        this.onChainTotal =
          entries.length < ON_CHAIN_PAGE_SIZE
            ? this.onChainTransactions.length
            : totalCount;
      });
    } finally {
      runInAction(() => {
        if (requestId === this.onChainRequestId) {
          this.isLoadingOnChain = false;
        }
      });
    }
  }

  async addTransaction(accountAddress: string, entry: TransactionHistoryEntry) {
    await StorageUtil.setTransactionHistoryEntry(accountAddress, entry);
    await this.loadHistory(accountAddress, undefined, { background: true });
    if (
      entry.pendingStatus === "confirmed" ||
      entry.pendingStatus === "failed"
    ) {
      browser.runtime
        .sendMessage({
          name: LOCK_MANAGER_MESSAGES.SEND_TX_NOTIFICATION,
          data: {
            status: entry.pendingStatus,
            amount: entry.amount,
            tokenSymbol: entry.tokenSymbol,
            txHash: entry.transactionHash,
            rolledBackContractCall:
              isRolledBackContractCall(entry) || undefined,
          },
        })
        .catch(() => {});
    }
  }

  async updateTransaction(
    accountAddress: string,
    transactionHash: string,
    updates: Partial<TransactionHistoryEntry>,
  ) {
    await StorageUtil.updateTransactionHistoryEntry(
      accountAddress,
      transactionHash,
      updates,
    );
    await this.loadHistory(accountAddress, undefined, { background: true });
  }

  setFilter(filter: TokenFilter) {
    this.filter = filter;
  }

  async clearHistory(accountAddress: string) {
    await StorageUtil.clearTransactionHistory(accountAddress);
    runInAction(() => {
      this.transactions = [];
    });
  }

  startPolling(accountAddress: string, qrlInstance: QrlInstance) {
    this.stopPolling();

    const poll = async () => {
      const pending = this.pendingTransactions;
      if (pending.length === 0) {
        this.stopPolling();
        return;
      }

      for (const tx of pending) {
        try {
          const receipt = await qrlInstance.getTransactionReceipt(
            tx.transactionHash,
          );
          const update = transactionFailureUpdate(
            { receipt },
            tx.transactionHash,
          );
          if (update.receiptStatusVerified) {
            const newStatus = update.pendingStatus;
            // Re-read storage immediately before writing: the service
            // worker's own dApp-transaction watcher (dAppTransactionWatcher.ts)
            // can confirm the same hash out-of-band between this interval
            // starting and now, from `this.transactions`'s own stale
            // snapshot. Notifying again for a hash already terminal in
            // storage would double the desktop notification.
            const freshEntry = (
              await StorageUtil.getTransactionHistory(accountAddress)
            ).find(
              (entry) =>
                entry.transactionHash.toLowerCase() ===
                tx.transactionHash.toLowerCase(),
            );
            const alreadyTerminal =
              freshEntry?.pendingStatus === "confirmed" ||
              freshEntry?.pendingStatus === "failed";
            await this.updateTransaction(
              accountAddress,
              tx.transactionHash,
              update,
            );
            if (!alreadyTerminal) {
              browser.runtime
                .sendMessage({
                  name: LOCK_MANAGER_MESSAGES.SEND_TX_NOTIFICATION,
                  data: {
                    status: newStatus,
                    amount: tx.amount,
                    tokenSymbol: tx.tokenSymbol,
                    txHash: tx.transactionHash,
                    rolledBackContractCall:
                      isRolledBackContractCall({ ...tx, ...update }) ||
                      undefined,
                  },
                })
                .catch(() => {});
            }
          }
        } catch (error) {
          console.error(`Polling error for ${tx.transactionHash}:`, error);
        }
      }

      await this.reconcileReplacedTransactions(accountAddress);
    };
    this.pollingInterval = setInterval(() => {
      poll().catch((error: unknown) => {
        console.error("Failed to poll transaction history:", error);
      });
    }, 10000);
  }

  /**
   * Settles originals whose replacement already landed.
   *
   * Speed Up and Cancel mark the original from the broadcast callback. If
   * the surface is destroyed between signing and that callback (closing the
   * popup does exactly that), nothing marks it, and the original sits
   * pending forever while its nonce has already been spent. Another
   * transaction from the same account on the same chain that reached a block
   * with the same nonce is proof the original can never be mined, so it is
   * settled here. Nonces start over on every chain, so a transaction of
   * another chain proves nothing.
   */
  async reconcileReplacedTransactions(accountAddress: string) {
    const stillPending = this.transactions.filter(needsReceipt);
    for (const tx of stillPending) {
      if (tx.nonce === undefined) continue;
      const replacement = this.transactions.find(
        (other) =>
          other.nonce === tx.nonce &&
          other.chainId.toLowerCase() === tx.chainId.toLowerCase() &&
          !other.isInternal &&
          reachedABlock(other) &&
          other.transactionHash.toLowerCase() !==
            tx.transactionHash.toLowerCase(),
      );
      if (!replacement) continue;
      // A cancel is a zero-value self-send, which the UI reports under its
      // own status. An action already recorded on the original wins: the
      // flow that started the replacement knows what it sent.
      const replacedByAction =
        tx.replacedByAction ??
        (isCancellation(replacement, accountAddress) ? "cancel" : "speed-up");
      await this.updateTransaction(accountAddress, tx.transactionHash, {
        pendingStatus: replacedByAction === "cancel" ? "cancelled" : "replaced",
        replacementTransactionHash: replacement.transactionHash,
        replacedByAction,
      });
    }
  }

  stopPolling() {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }
}

export default TransactionHistoryStore;
