import { Button } from "@/components/UI/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/UI/Card";
import { Separator } from "@/components/UI/Separator";
import { getExplorerApiBase } from "@/configuration/assetDiscoveryConfig";
import { isFiatChain } from "@/configuration/pinnedNetworks";
import { NATIVE_TOKEN_UNITS_OF_GAS } from "@/constants/nativeToken";
import { formatFiatCompact } from "@/functions/formatFiat";
import {
  isFailedOnChainWithoutTransfer,
  isRolledBackContractCall,
} from "@/functions/contractCallEntry";
import { formatTransactionAmount } from "@/functions/formatTransactionAmount";
import { getOptimalGasFee } from "@/functions/getOptimalGasFee";
import { transactionFailureUpdate } from "@/functions/transactionOutcome";
import { useCopy } from "@/hooks/useCopy";
import { useStore } from "@/stores/store";
import type {
  PendingStatus,
  TransactionHistoryEntry,
} from "@/types/transactionHistory";
import StorageUtil from "@/utilities/storageUtil";
import { getStoredValue } from "@/utilities/storageGuards";
import { isTransactionDetailEntry } from "@/utilities/transactionHistoryGuards";
import { utils } from "@theqrl/web3";
import { BigNumber } from "bignumber.js";
import {
  Ban,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Loader,
  Zap,
} from "lucide-react";
import { observer } from "mobx-react-lite";
import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import browser from "webextension-polyfill";
import BackButton from "../../../../Shared/BackButton/BackButton";
import CircuitBackground from "../../../../Shared/CircuitBackground/CircuitBackground";
import ReplacementConfirmationDialog from "./ReplacementConfirmationDialog";

const CopyableField = ({ label, value }: { label: string; value: string }) => {
  const { copied, copy } = useCopy({ resetAfterMs: 1000 });

  const onCopy = () => {
    void copy(value);
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-start gap-2">
        <span className="break-all text-sm font-medium text-secondary">
          {value}
        </span>
        <button
          onClick={onCopy}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={`Copy ${label}`}
        >
          {copied ? (
            <Check className="h-4 w-4 text-success" />
          ) : (
            <Copy className="h-4 w-4" />
          )}
        </button>
      </div>
    </div>
  );
};

function getDisplayStatus(
  pendingStatus?: PendingStatus,
  status?: boolean,
): PendingStatus {
  if (pendingStatus) return pendingStatus;
  return status ? "confirmed" : "failed";
}

const STATUS_BADGE_CONFIG: Record<
  string,
  { className: string; labelKey: string } | undefined
> = {
  pending: {
    className: "bg-amber-500/10 text-amber-500",
    labelKey: "txDetail.statusPending",
  },
  confirmed: {
    className: "bg-success/10 text-success",
    labelKey: "txDetail.statusConfirmed",
  },
  failed: {
    className: "bg-destructive/10 text-destructive",
    labelKey: "txDetail.statusFailed",
  },
  replaced: {
    className: "bg-muted text-muted-foreground",
    labelKey: "txDetail.statusReplaced",
  },
  cancelled: {
    className: "bg-muted text-muted-foreground",
    labelKey: "txDetail.statusCancelled",
  },
  dropped: {
    className: "bg-muted text-muted-foreground",
    labelKey: "txDetail.statusDropped",
  },
};

const DEFAULT_BADGE_CONFIG = {
  className: "bg-muted text-muted-foreground",
  labelKey: "txDetail.statusUnknown",
};

/**
 * The active chain's own block explorer, for an entry on that chain, as an
 * https base without a trailing slash. Undefined for an entry on another
 * chain, a chain without an explorer, or one that is not https. The QRL 1.0
 * explorer indexes no QRL 2.0 chain, so it never gets a link either.
 */
const LEGACY_EXPLORER_HOST = "explorer.theqrl.org";

const chainExplorerBase = (
  activeChain: { chainId: string; defaultBlockExplorerUrl: string },
  entryChainId: string,
): string | undefined => {
  if (activeChain.chainId.toLowerCase() !== entryChainId.toLowerCase()) {
    return undefined;
  }
  try {
    const url = new URL(activeChain.defaultBlockExplorerUrl);
    if (url.protocol !== "https:" || url.hostname === LEGACY_EXPLORER_HOST) {
      return undefined;
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
};

const TransactionDetail = observer(() => {
  const { t } = useTranslation();
  const {
    qrlStore,
    lockStore,
    transactionHistoryStore,
    priceStore,
    settingsStore,
  } = useStore();
  const location = useLocation();
  const navigate = useNavigate();
  const routeState: unknown = location.state;
  const routeTransaction = getStoredValue(routeState, "transaction");
  const transaction = isTransactionDetailEntry(routeTransaction)
    ? routeTransaction
    : undefined;
  const initialAction = getStoredValue(routeState, "action");

  const [speedUpDialogOpen, setSpeedUpDialogOpen] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [estimatedNewGasFee, setEstimatedNewGasFee] = useState("");
  const [actionError, setActionError] = useState("");

  // Open dialog automatically if navigated with an action
  useEffect(() => {
    if (initialAction === "speed-up") setSpeedUpDialogOpen(true);
    else if (initialAction === "cancel") setCancelDialogOpen(true);
  }, [initialAction]);

  const estimateReplacementGas = useCallback(
    async (tx: TransactionHistoryEntry, isCancelAction: boolean) => {
      try {
        const { baseFeePerGas, maxPriorityFeePerGas: networkPriorityFee } =
          await qrlStore.getGasFeeData({ tier: "aggressive" });

        const gasLimit = isCancelAction
          ? BigInt(NATIVE_TOKEN_UNITS_OF_GAS)
          : BigInt(tx.gasLimit ?? NATIVE_TOKEN_UNITS_OF_GAS);

        // Network-based estimate
        const networkEstimate = gasLimit * (baseFeePerGas + networkPriorityFee);

        // Original cost + 10% minimum bump
        const origCost = BigInt(tx.gasUsed) * BigInt(tx.effectiveGasPrice);
        const minBumpedCost = origCost + (origCost * BigInt(10)) / BigInt(100);

        // Use whichever is higher
        const finalEstimate =
          networkEstimate > minBumpedCost ? networkEstimate : minBumpedCost;

        const estimatedCost = utils.fromPlanck(finalEstimate, "quanta");
        setEstimatedNewGasFee(estimatedCost);
      } catch {
        setEstimatedNewGasFee("");
      }
    },
    [qrlStore],
  );

  useEffect(() => {
    if (speedUpDialogOpen && transaction) {
      void estimateReplacementGas(transaction, false);
    } else if (cancelDialogOpen && transaction) {
      void estimateReplacementGas(transaction, true);
    }
  }, [
    speedUpDialogOpen,
    cancelDialogOpen,
    transaction,
    estimateReplacementGas,
  ]);

  const handleReplacement = async (action: "speed-up" | "cancel") => {
    if (!transaction) return;
    setIsProcessing(true);
    setActionError("");

    try {
      // Determine signing method
      const isLedger = await StorageUtil.isLedgerAccount(transaction.from);
      if (isLedger) {
        setActionError(
          "Ledger replacement transactions are not yet supported.",
        );
        setIsProcessing(false);
        return;
      }

      const mnemonicPhrases = await lockStore.getMnemonicPhrases(
        transaction.from,
      );
      if (!mnemonicPhrases) {
        setActionError(
          "Could not retrieve account keys. Is the wallet unlocked?",
        );
        setIsProcessing(false);
        return;
      }

      const result = await qrlStore.signAndSendReplacementTransaction(
        transaction,
        action,
        mnemonicPhrases,
        { tier: "aggressive" },
      );

      if (result.error) {
        setActionError(result.error);
        setIsProcessing(false);
        return;
      }

      if (!result.rawTransaction || !result.transactionHash) {
        setActionError("Signing succeeded but no transaction was produced.");
        setIsProcessing(false);
        return;
      }

      const replacementHash = result.transactionHash;

      // The broadcast handler below marks the original, once the node has
      // actually taken the replacement. At this point the replacement has
      // only been signed, and a broadcast the node rejects (an underpriced
      // replacement, a stale nonce) used to leave the original reading
      // "Replaced" while it was still the only live transaction, with
      // nothing to restore it.
      const markOriginalReplaced = async () => {
        await transactionHistoryStore.updateTransaction(
          transaction.from,
          transaction.transactionHash,
          {
            pendingStatus: action === "speed-up" ? "replaced" : "cancelled",
            replacementTransactionHash: replacementHash,
            replacedByAction: action,
          },
        );
      };

      // For Speed Up: add the replacement TX to history as pending
      // For Cancel: don't add the self-send to history (it's just a technical detail)
      if (action === "speed-up") {
        const { chainId } = await StorageUtil.getActiveBlockChain();
        const replacementEntry: TransactionHistoryEntry = {
          id: replacementHash,
          from: transaction.from,
          to: transaction.to,
          amount: transaction.amount,
          tokenSymbol: transaction.tokenSymbol,
          tokenName: transaction.tokenName,
          isQrc20Token: transaction.isQrc20Token,
          tokenContractAddress: transaction.tokenContractAddress,
          tokenDecimals: transaction.tokenDecimals,
          transactionHash: replacementHash,
          blockNumber: "",
          gasUsed: "",
          effectiveGasPrice: "",
          status: false,
          timestamp: Date.now(),
          chainId,
          pendingStatus: "pending",
          nonce: transaction.nonce,
          // Carry the fields a subsequent speed-up needs to rebuild the
          // transaction faithfully. Dropping data/gasLimit made a second
          // speed-up of a token/NFT transfer send an empty contract call.
          data: transaction.data,
          gasLimit: transaction.gasLimit,
          maxFeePerGas: transaction.maxFeePerGas,
          maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
        };

        await transactionHistoryStore.addTransaction(
          transaction.from,
          replacementEntry,
        );
      }

      // Send the replacement TX in the background (don't block navigation)
      let originalMarked = false;
      const markOriginalOnce = async () => {
        if (originalMarked) return;
        originalMarked = true;
        await markOriginalReplaced();
      };

      qrlStore
        .sendRawTransaction(result.rawTransaction, () => {
          // The node accepted the broadcast: from here the original is
          // genuinely superseded, whatever the replacement's own fate.
          markOriginalOnce().catch((error: unknown) => {
            console.error(
              "[handleReplacement] Failed to update original transaction:",
              error,
            );
          });
        })
        .then(
          async (receipt) => {
            // A receipt implies the broadcast landed, so the original is
            // settled here too for transports that report no hash event.
            await markOriginalOnce();
            if (action === "speed-up") {
              const update = transactionFailureUpdate(
                { receipt },
                replacementHash,
              );
              if (update.receiptStatusVerified) {
                await transactionHistoryStore.updateTransaction(
                  transaction.from,
                  replacementHash,
                  update,
                );
              }
            }
          },
          async (err: unknown) => {
            console.error("[handleReplacement] sendRawTransaction error:", err);
            if (action === "speed-up") {
              await transactionHistoryStore.updateTransaction(
                transaction.from,
                replacementHash,
                transactionFailureUpdate(err, replacementHash),
              );
            }
          },
        )
        .catch((error: unknown) => {
          console.error(
            "[handleReplacement] Failed to update transaction history:",
            error,
          );
        });

      // Navigate back to history immediately
      await navigate(-1);
    } catch (error) {
      setActionError(
        `${action === "speed-up" ? "Speed up" : "Cancel"} failed: ${String(error)}`,
      );
      setIsProcessing(false);
    }
  };

  if (!transaction) {
    return (
      <div className="w-full">
        <CircuitBackground />
        <div className="page-enter relative z-10 p-8">
          <BackButton />
          <Card className="w-full">
            <CardContent className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
              <FileText className="h-12 w-12" />
              <p className="text-sm">{t("txDetail.notFound")}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const {
    amount,
    tokenSymbol,
    status,
    pendingStatus,
    from,
    to,
    transactionHash,
    blockNumber,
    gasUsed,
    effectiveGasPrice,
    timestamp,
    replacementTransactionHash,
    replacedByAction,
  } = transaction;

  // Received transfers (explorer-sourced) carry a fee the SENDER paid;
  // presenting amount + fee as "total cost" would misstate them.
  const activeAddress = qrlStore.activeAccount.accountAddress.toLowerCase();
  const isIncoming =
    !!activeAddress &&
    to.toLowerCase() === activeAddress &&
    from.toLowerCase() !== activeAddress;

  const displayStatus = getDisplayStatus(pendingStatus, status);
  const badgeConfig =
    STATUS_BADGE_CONFIG[displayStatus] ?? DEFAULT_BADGE_CONFIG;
  const isPending = displayStatus === "pending";
  const isRolledBack = isRolledBackContractCall(transaction);
  const movedNothing = isFailedOnChainWithoutTransfer(transaction);
  // Speed Up and Cancel reuse the entry's nonce on the active chain, so they
  // are offered only for an entry sent on that chain. An entry of another
  // chain (the previous test network included) would be sent again there.
  const canReplace =
    isPending &&
    transaction.nonce !== undefined &&
    transaction.chainId.toLowerCase() ===
      qrlStore.qrlConnection.blockchain.chainId.toLowerCase();

  // Explorer-sourced entries have no gas breakdown, only the fee the
  // explorer pre-computed in QRL units.
  const hasGasBreakdown = gasUsed !== "" && effectiveGasPrice !== "";
  const totalGasFeeInPlanck = Number(gasUsed) * Number(effectiveGasPrice);
  const totalGasFeeQrl =
    transaction.paidFeesQrl ??
    (hasGasBreakdown
      ? utils.fromPlanck(totalGasFeeInPlanck, "quanta")
      : undefined);
  const gasPriceQrl = utils.fromPlanck(Number(effectiveGasPrice), "quanta");
  // A token transfer costs the tokens and, on top, a fee in the native coin.
  // The two have different units, so the fee stays on its own here and the
  // row below shows them side by side.
  // A call that failed on chain moved nothing: its cost is the fee alone.
  const isTokenTransfer = transaction.isQrc20Token;
  const totalCost =
    totalGasFeeQrl === undefined
      ? undefined
      : isTokenTransfer || movedNothing
        ? totalGasFeeQrl
        : new BigNumber(String(amount)).plus(totalGasFeeQrl).toFixed();

  // The detail screen keeps every digit and only drops the padding zeros.
  const exactAmount = formatTransactionAmount(amount)?.exact ?? String(amount);

  const { showBalanceAndPrice, currency } = settingsStore;
  const { price: qrlPrice, currency: quoteCurrency } =
    priceStore.quoteFor(currency);
  // The entry's own chain has to be the pinned mainnet too: history can
  // still hold entries from the chain that was active before a switch.
  const showFiat =
    showBalanceAndPrice &&
    qrlStore.isFiatNetwork &&
    isFiatChain({ chainId: transaction.chainId }) &&
    qrlPrice > 0 &&
    !isTokenTransfer;
  const fiatAmount = showFiat
    ? formatFiatCompact(amount, qrlPrice, quoteCurrency)
    : "";
  const fiatGasFee =
    showFiat && totalGasFeeQrl !== undefined
      ? formatFiatCompact(totalGasFeeQrl, qrlPrice, quoteCurrency)
      : "";
  const fiatTotalCost =
    showFiat && totalCost !== undefined
      ? formatFiatCompact(totalCost, qrlPrice, quoteCurrency)
      : "";

  const formattedDate = new Date(timestamp).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  // Chains indexed by ShorScan link there (the web explorer and its API
  // share an origin). Any other chain links to its own block explorer when
  // the entry belongs to the active chain and that explorer is an https
  // URL; otherwise there is no link.
  const explorerBase =
    getExplorerApiBase(transaction.chainId) ??
    chainExplorerBase(qrlStore.qrlConnection.blockchain, transaction.chainId);
  const explorerTxUrl = explorerBase
    ? `${explorerBase}/tx/${transactionHash}`
    : undefined;

  const openInExplorer = () => {
    if (explorerTxUrl) {
      browser.tabs.create({ url: explorerTxUrl }).catch((error: unknown) => {
        console.error("Failed to open block explorer:", error);
      });
    }
  };

  return (
    <div className="w-full">
      <CircuitBackground />
      <div className="page-enter relative z-10 p-8">
        <BackButton />
        <Card className="w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5" />
              {t("txDetail.title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <div
                className={`inline-flex w-fit items-center rounded-full px-3 py-1 text-sm font-medium ${badgeConfig.className}`}
              >
                {isPending && <Loader className="mr-1 h-3 w-3 animate-spin" />}
                {t(
                  isRolledBack
                    ? "txDetail.statusRolledBack"
                    : badgeConfig.labelKey,
                )}
              </div>
            </div>

            {isRolledBack && (
              <p className="text-sm text-muted-foreground">
                {totalGasFeeQrl === undefined
                  ? t("txDetail.rolledBackNoticeNoFee")
                  : t("txDetail.rolledBackNotice", {
                      fee: getOptimalGasFee(totalGasFeeQrl),
                    })}
              </p>
            )}

            {/* Speed Up / Cancel buttons for pending TXs */}
            {canReplace && (
              <>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    className="flex-1 border-amber-500/50 text-amber-500 hover:bg-amber-500/10"
                    onClick={() => {
                      setSpeedUpDialogOpen(true);
                    }}
                  >
                    <Zap className="mr-2 h-4 w-4" />
                    {t("txDetail.speedUp")}
                  </Button>
                  <Button
                    variant="outline"
                    className="flex-1 border-destructive/50 text-destructive hover:bg-destructive/10"
                    onClick={() => {
                      setCancelDialogOpen(true);
                    }}
                  >
                    <Ban className="mr-2 h-4 w-4" />
                    {t("txDetail.cancel")}
                  </Button>
                </div>
                <Separator />
              </>
            )}

            {/* Replacement info for replaced/cancelled TXs */}
            {(displayStatus === "replaced" || displayStatus === "cancelled") &&
              replacementTransactionHash && (
                <>
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">
                      {replacedByAction === "speed-up"
                        ? t("txDetail.replacedBy")
                        : t("txDetail.cancelledBy")}
                    </span>
                    <span className="break-all text-sm font-medium text-secondary">
                      {replacementTransactionHash}
                    </span>
                  </div>
                  <Separator />
                </>
              )}

            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                {t(
                  movedNothing
                    ? "txDetail.amountNotTransferred"
                    : "txDetail.amount",
                )}
              </span>
              <span className="break-all font-numeric text-lg font-bold">
                {exactAmount} {tokenSymbol}
              </span>
              {fiatAmount && !movedNothing && (
                <span className="font-numeric text-xs text-muted-foreground">
                  {fiatAmount}
                </span>
              )}
            </div>

            <Separator />

            <CopyableField label={t("txDetail.from")} value={from} />
            <CopyableField label={t("txDetail.to")} value={to} />

            <Separator />

            <CopyableField
              label={t("txDetail.transactionHash")}
              value={transactionHash}
            />

            <Separator />

            {!isPending && (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">
                      {t("txDetail.blockNumber")}
                    </span>
                    <span className="font-numeric text-sm font-medium">
                      {blockNumber}
                    </span>
                  </div>
                  {hasGasBreakdown && (
                    <>
                      <div className="flex flex-col gap-1">
                        <span className="text-xs text-muted-foreground">
                          {t("txDetail.gasUsed")}
                        </span>
                        <span className="font-numeric text-sm font-medium">
                          {Number(gasUsed).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-xs text-muted-foreground">
                          {t("txDetail.gasPrice")}
                        </span>
                        <span className="font-numeric text-sm font-medium">
                          {getOptimalGasFee(gasPriceQrl)}
                        </span>
                      </div>
                    </>
                  )}
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">
                      {t("txDetail.totalGasFee")}
                    </span>
                    <span className="font-numeric text-sm font-medium">
                      {totalGasFeeQrl === undefined
                        ? "Unavailable"
                        : getOptimalGasFee(totalGasFeeQrl)}
                    </span>
                    {fiatGasFee && (
                      <span className="font-numeric text-[10px] text-muted-foreground">
                        {fiatGasFee}
                      </span>
                    )}
                  </div>
                </div>

                {!isIncoming && (
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">
                      {t("txDetail.totalCost")}
                    </span>
                    <span className="font-numeric text-sm font-bold">
                      {totalCost === undefined
                        ? "Unavailable"
                        : isTokenTransfer
                          ? `${exactAmount} ${tokenSymbol} + ${getOptimalGasFee(totalCost)}`
                          : getOptimalGasFee(totalCost)}
                    </span>
                    {fiatTotalCost && (
                      <span className="font-numeric text-xs text-muted-foreground">
                        {fiatTotalCost}
                      </span>
                    )}
                  </div>
                )}

                <Separator />
              </>
            )}

            {isPending && (
              <div className="flex items-center gap-2 text-sm text-amber-500">
                <Loader className="h-4 w-4 animate-spin" />
                {t("txDetail.waiting")}
              </div>
            )}

            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                {t("txDetail.dateTime")}
              </span>
              <span className="text-sm font-medium">{formattedDate}</span>
            </div>

            {explorerTxUrl && !isPending && (
              <>
                <Separator />
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={openInExplorer}
                >
                  <ExternalLink className="mr-2 h-4 w-4" />
                  {t("txDetail.viewExplorer")}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Confirmation dialogs */}
      <ReplacementConfirmationDialog
        open={speedUpDialogOpen}
        onOpenChange={setSpeedUpDialogOpen}
        action="speed-up"
        originalTransaction={transaction}
        estimatedNewGasFee={estimatedNewGasFee}
        isProcessing={isProcessing}
        error={actionError}
        onConfirm={() => {
          void handleReplacement("speed-up");
        }}
      />
      <ReplacementConfirmationDialog
        open={cancelDialogOpen}
        onOpenChange={setCancelDialogOpen}
        action="cancel"
        originalTransaction={transaction}
        estimatedNewGasFee={estimatedNewGasFee}
        isProcessing={isProcessing}
        error={actionError}
        onConfirm={() => {
          void handleReplacement("cancel");
        }}
      />
    </div>
  );
});

export default TransactionDetail;
