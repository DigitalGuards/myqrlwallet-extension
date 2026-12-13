import { splitFormattedBalance } from "@/functions/formatBalance";
import { formatFiatCompact } from "@/functions/formatFiat";
import { parseBalanceValue } from "@/functions/parseBalanceValue";
import { ROUTES } from "@/router/router";
import { useStore } from "@/stores/store";
import AddressFingerprint from "@/components/QrlWeb3Wallet/ScreenLoader/Shared/AddressDisplay/AddressFingerprint";
import { useCopy } from "@/hooks/useCopy";
import {
  Check,
  Copy,
  Maximize2,
  TrendingDown,
  TrendingUp,
  WifiOff,
  X,
} from "lucide-react";
import { observer } from "mobx-react-lite";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

/**
 * Hero balance block, styled after the qrlwallet.com Home card: centered
 * balance, fiat estimate with 24h trend, and the address in a split recessed
 * action bar (copy on the left, full address view on the right).
 */
const ActiveAccountDisplay = observer(() => {
  const { qrlStore, priceStore, settingsStore } = useStore();
  const { activeAccount, getAccountBalance, qrlConnection } = qrlStore;
  const { accountAddress } = activeAccount;
  const { areBalancesStale } = qrlConnection;
  const { currency } = settingsStore;
  // Fiat values show on the pinned mainnet alone, and only when wanted.
  const showFiat = settingsStore.showBalanceAndPrice && qrlStore.isFiatNetwork;

  const { t } = useTranslation();
  const { copied: copiedAddress, failed: copyFailed, copy } = useCopy();

  const accountBalance = getAccountBalance(accountAddress);
  // The store formats balances as "<amount> <unit>"; split them so the unit
  // can sit on its own smaller line under the amount, and re-apply the shared
  // decimals rule so this reads the same as the web wallet.
  const { amount: balanceAmount, unit: balanceUnit } =
    splitFormattedBalance(accountBalance);
  const numericBalance = parseBalanceValue(accountBalance).toNumber();
  // Quoted in the user's currency where there is a usable quote for it,
  // in dollars otherwise, so the number and its symbol always agree.
  const {
    price,
    currency: quoteCurrency,
    change24h,
  } = priceStore.quoteFor(currency);
  const fiatDisplay =
    showFiat && price > 0
      ? formatFiatCompact(numericBalance, price, quoteCurrency)
      : "";
  const showChange = showFiat && price > 0 && change24h !== 0;

  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <div className="flex flex-col items-center">
        <div className="animate-appear-in font-numeric text-3xl font-bold tracking-tight text-foreground">
          {balanceAmount}
        </div>
        {balanceUnit && (
          <div className="font-numeric text-sm font-medium text-muted-foreground">
            {balanceUnit}
          </div>
        )}
      </div>
      {areBalancesStale && (
        <div className="flex items-center gap-1 text-xs text-destructive">
          <WifiOff className="h-3 w-3 shrink-0" />
          <span>{t("chain.balancesStale")}</span>
        </div>
      )}
      {fiatDisplay && (
        <div className="flex items-center gap-2 font-numeric text-sm text-muted-foreground">
          <span>{fiatDisplay}</span>
          {showChange && (
            <span
              className={`flex items-center gap-0.5 font-numeric text-xs ${change24h >= 0 ? "text-success" : "text-destructive"}`}
            >
              {change24h >= 0 ? (
                <TrendingUp className="h-3 w-3" />
              ) : (
                <TrendingDown className="h-3 w-3" />
              )}
              {Math.abs(change24h).toFixed(2)}%
            </span>
          )}
        </div>
      )}
      <div className="inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-identity-accent/20 bg-black/25">
        <button
          type="button"
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 px-2.5 py-1 transition-colors hover:bg-identity-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={
            copyFailed ? t("common.copyFailed") : t("receive.copyAddress")
          }
          title={accountAddress}
          onClick={() => void copy(accountAddress)}
        >
          <AddressFingerprint
            address={accountAddress}
            className="text-xs text-identity-accent"
          />
          {copyFailed ? (
            <X className="h-3.5 w-3.5 shrink-0 text-destructive" />
          ) : copiedAddress ? (
            <Check className="h-3.5 w-3.5 shrink-0 text-success" />
          ) : (
            <Copy className="h-3.5 w-3.5 shrink-0 text-identity-accent/70" />
          )}
        </button>
        <span
          className="w-px self-stretch bg-identity-accent/20"
          aria-hidden="true"
        />
        <Link
          to={ROUTES.RECEIVE}
          className="inline-flex shrink-0 items-center justify-center px-2 py-1 text-muted-foreground transition-colors hover:bg-identity-accent/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={t("account.showFullAddress")}
          title={t("account.showFullAddress")}
        >
          <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
});

export default ActiveAccountDisplay;
