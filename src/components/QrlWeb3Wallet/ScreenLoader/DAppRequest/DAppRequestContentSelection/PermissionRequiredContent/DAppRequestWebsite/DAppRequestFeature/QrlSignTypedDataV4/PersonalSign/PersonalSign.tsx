import { Button } from "@/components/UI/Button";
import { Label } from "@/components/UI/Label";
import FullAddress from "@/components/QrlWeb3Wallet/ScreenLoader/Shared/AddressDisplay/FullAddress";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/UI/Tooltip";
import {
  isWalletLockedError,
  walletLockedProviderError,
} from "@/functions/describeExtensionError";
import { decodePersonalSignMessage } from "@/functions/decodePersonalSignMessage";
import { getHexSeedFromMnemonic } from "@/functions/getHexSeedFromMnemonic";
import { useStore } from "@/stores/store";
import type { ResponseRecorder } from "@/stores/dAppRequestStore";
import { areAddressesEquivalent } from "@/utilities/addressUtil";
import { readApprovalParams } from "@/utilities/approvalGuards";
import { isRecord } from "@/utilities/storageGuards";
import { sanitizeForDisplay } from "@/utilities/stringUtil";
import { rpcErrors } from "@theqrl/qrl-wallet-provider";
import { MLDSA87, ExtendedSeed } from "@theqrl/wallet.js";
import { bytesToHex } from "@theqrl/web3-utils";
import { parseAndValidateSeed } from "@theqrl/web3-qrl-accounts";
import { Copy } from "lucide-react";
import { observer } from "mobx-react-lite";
import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { revalidateAuthorizedDAppRequest } from "@/scripts/utils/restrictedMethodsMiddlewareUtils";

const isPersonalSignParams = (
  value: unknown,
): value is { 0: string; 1: string } => {
  const params = readApprovalParams(value);
  return typeof params?.[0] === "string" && typeof params[1] === "string";
};

const PersonalSign = observer(() => {
  const { t } = useTranslation();
  const { lockStore, qrlStore, dAppRequestStore } = useStore();
  const { qrlInstance } = qrlStore;
  const { dAppRequestData } = dAppRequestStore;
  const [isWalletLocked, setIsWalletLocked] = useState(false);

  const rawParams: unknown = dAppRequestData?.params;
  const params = isPersonalSignParams(rawParams) ? rawParams : undefined;
  const rawMessage = params?.[0] ?? "";
  const { text: decodedChallenge, wasHexDecoded: isHexEncoded } =
    decodePersonalSignMessage(rawMessage);
  const { sanitized: challenge, hadHidden: hasHiddenChars } =
    sanitizeForDisplay(decodedChallenge);
  const fromAddress = params?.[1] ?? "";

  // Registered whatever the node is doing. Signing is local, and a send
  // that needs the node fails with a real error; the callback being absent
  // instead let the store's no-op default answer the page with an empty
  // success. The effect also no longer re-runs on a connectivity flip.
  useEffect(() => {
    const onPermissionCallBack = async (
      hasApproved: boolean,
      record: ResponseRecorder,
    ) => {
      if (hasApproved) {
        if (!params) {
          record({ error: rpcErrors.invalidParams() });
          return;
        }
        const authorization =
          await revalidateAuthorizedDAppRequest(dAppRequestData);
        if (!authorization.canProceed) {
          record({ error: authorization.proceedError });
          return;
        }
        // Must await: onPermission reads responseData the moment this
        // resolves, so a bare call would send the dApp an empty result
        // before signing finishes.
        await personalSign(record);
      }
    };
    dAppRequestStore.setOnPermissionCallBack(
      onPermissionCallBack,
      dAppRequestData?.requestId,
    );
  }, [dAppRequestData]);

  const copyMessage = () => {
    navigator.clipboard.writeText(challenge).catch((error: unknown) => {
      console.error("Failed to copy the signing message:", error);
    });
  };

  const personalSign = async (record: ResponseRecorder) => {
    try {
      const mnemonicPhrases = await lockStore.getMnemonicPhrases(fromAddress);
      const seed = getHexSeedFromMnemonic(mnemonicPhrases);
      const account: unknown = qrlInstance?.accounts.seedToAccount(seed);
      const addressFromMnemonic = isRecord(account)
        ? account.address
        : undefined;
      if (!areAddressesEquivalent(fromAddress, addressFromMnemonic)) {
        throw new Error("Mnemonic phrases did not match with the address");
      }
      const signedMessage: unknown = qrlInstance?.accounts.sign(
        rawMessage,
        seed,
      );
      const signature = isRecord(signedMessage)
        ? signedMessage.signature
        : undefined;

      const seedUint8Array = parseAndValidateSeed(seed);
      const extSeed = new ExtendedSeed(seedUint8Array);
      const acc = MLDSA87.newWalletFromExtendedSeed(extSeed);
      const publicKey = bytesToHex(acc.getPK());

      if (typeof signature === "string" && signature && publicKey) {
        record({
          signature,
          publicKey,
        });
      } else {
        throw new Error("Message data could not be signed");
      }
    } catch (error) {
      if (isWalletLockedError(error)) {
        // getMnemonicPhrases() hit the SW's locked-wallet guard (L1, PR
        // #71 audit): this surface's own isLocked belief was stale. Force
        // a re-check so ScreenLoader can swap to the lock screen, show a
        // translated message here too, and give the dApp a stable
        // EIP-1193 error; the raw guard text never reaches the dApp response.
        setIsWalletLocked(true);
        void lockStore.readLockState();
        record({ error: walletLockedProviderError() });
        return;
      }
      record({ error });
    }
  };

  useEffect(() => {
    dAppRequestStore.setCanProceed(params !== undefined);
  }, [dAppRequestData]);

  return (
    <div className="flex flex-col gap-2 rounded-md p-2">
      {isWalletLocked && (
        <div className="rounded border border-red-500/60 bg-red-500/10 p-2 text-xs text-red-700 dark:text-red-300">
          {t("account.walletLockedError")}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <div>{t("dapp.signature.fromAddress")}</div>
        <FullAddress
          address={fromAddress}
          className="w-full font-bold text-identity-accent"
        />
      </div>
      <div className="flex flex-col gap-1">
        <div>{t("dapp.signature.message")}</div>
        {!isHexEncoded && (
          <div className="text-xs text-amber-600 dark:text-amber-300">
            Message is not hex-encoded; displaying raw input.
          </div>
        )}
        {hasHiddenChars && (
          <div className="text-xs text-red-600">
            Warning: this message contained hidden formatting characters
            (bidirectional, zero-width, or control); they have been removed from
            the display. The bytes signed will still include them.
          </div>
        )}
        <div className="flex justify-between gap-2">
          <div className="max-h-[8rem] w-full overflow-auto break-words font-bold text-secondary">
            {challenge}
          </div>
          <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <Button
                className="h-7 w-8 hover:text-secondary"
                variant="outline"
                size="icon"
                aria-label={t("dapp.signature.copyMessage")}
                onClick={copyMessage}
              >
                <Copy size="16" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">
              <Label>{t("dapp.signature.copyMessage")}</Label>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  );
});

export default PersonalSign;
