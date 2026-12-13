import { profileStorageKey } from "@/utilities/profileStorage";
import { approvalProducedNothingProviderError } from "@/functions/describeExtensionError";
import type { StoredBlockchain as BlockchainDataType } from "@/utilities/storageGuards";
import { EXTENSION_MESSAGES } from "@/scripts/constants/streamConstants";
import {
  DAppRequestType,
  DAppResponseType,
} from "@/scripts/middlewares/middlewareTypes";
import { getSerializableObject } from "@/scripts/utils/scriptUtils";
import StorageUtil from "@/utilities/storageUtil";
import { isRecord } from "@/utilities/storageGuards";
import { isDAppRequest } from "@/utilities/approvalGuards";
import { toRequestOrigin } from "@/utilities/requestOrigin";
import { action, makeAutoObservable, observable } from "mobx";
import browser from "webextension-polyfill";

/**
 * Records a result into one specific approval run. Each permission callback
 * gets its own, bound to the request id that was on screen when the user
 * clicked, so a second approval starting while the first is still
 * broadcasting cannot collect the first one's transaction hash.
 */
export type ResponseRecorder = (data: Record<string, unknown>) => void;

type CurrentTabData = {
  favIconUrl: string;
  urlOrigin: string;
  title: string;
  connectedAccounts: string[];
  connectedBlockchains: BlockchainDataType[];
};

/**
 * The pending request a session-storage DAPPS value holds, if any, with the
 * id it carries (undefined for a request written without one).
 */
const storedRequestOf = (
  value: unknown,
): { requestId: string | undefined } | undefined => {
  if (!isRecord(value) || !value.DAPPS_REQUEST_DATA) return undefined;
  const request = value.DAPPS_REQUEST_DATA;
  return {
    requestId:
      isRecord(request) && typeof request.requestId === "string"
        ? request.requestId
        : undefined,
  };
};

const originFromTabUrl = (url?: string): string => toRequestOrigin(url) ?? "";

class DAppRequestStore {
  private currentTabFetchGeneration = 0;
  private dAppRequestReadGeneration = 0;
  // What each running approval has produced, kept per request id. A
  // surface can have more than one approval in flight (a request that is
  // still broadcasting while the user answers the next one), so a single
  // shared bucket could hand one approval's transaction hash to another.
  // Writes land here through the recorder handed to that run's callback,
  // which is bound to the id that was on screen when the user clicked.
  private inFlightResponseData = new Map<string, Record<string, unknown>>();
  currentTabData?: CurrentTabData;
  dAppRequestData?: DAppRequestType;
  responseData: Record<string, unknown> = {};
  canProceed: boolean = false;
  onPermissionCallBack: (
    hasApproved: boolean,
    record: ResponseRecorder,
  ) => Promise<void> = () => Promise.resolve();
  // Which request the registered handler belongs to, as the screen that
  // registered it saw it. `null` means no screen has registered one since
  // the pending request last changed (account selection never does).
  onPermissionCallBackBinding: { requestId: string | undefined } | null = null;
  // The id of the last request written to the slot, taken from the storage
  // event itself. dAppRequestData follows only after an async read, so an
  // approval finishing in that gap would otherwise not see its replacement.
  private lastWrittenRequestId: string | undefined;
  approvalProcessingStatus = {
    isProcessing: false,
    hasApproved: false,
    hasCompleted: false,
  };

  constructor() {
    makeAutoObservable(this, {
      dAppRequestData: observable.struct,
      responseData: observable.struct,
      readDAppRequestData: action.bound,
      addToResponseData: action.bound,
      setCanProceed: action.bound,
      setOnPermissionCallBack: action.bound,
      clearOnPermissionCallBack: action.bound,
      onPermission: action.bound,
      reportPendingTransactionHash: action.bound,
      approvalProcessingStatus: observable.struct,
      fetchCurrentTabData: action.bound,
      disconnectFromCurrentTab: action.bound,
    });
    this.refreshCurrentTab();
    this.subscribeToRequestStorage();
    this.subscribeToActiveTab();
  }

  private refreshCurrentTab() {
    this.fetchCurrentTabData().catch((error: unknown) => {
      console.warn("QrlWeb3Wallet: Failed to refresh the active dApp", error);
    });
  }

  private subscribeToActiveTab() {
    try {
      browser.tabs.onActivated.addListener(() => {
        this.refreshCurrentTab();
      });
      browser.tabs.onUpdated.addListener((_, changeInfo, tab) => {
        if (
          tab.active &&
          (changeInfo.url !== undefined || changeInfo.status === "complete")
        ) {
          this.refreshCurrentTab();
        }
      });
    } catch {
      // Tab events are unavailable in popup-only test contexts.
    }
  }

  private subscribeToRequestStorage() {
    // The side panel persists across dApp interactions, so when the
    // middleware writes a new request to session storage we need to
    // re-read it; without this the panel renders stale data from the
    // previous request.
    try {
      browser.storage.onChanged.addListener((changes, areaName) => {
        const dAppsKey = profileStorageKey("DAPPS");
        if (areaName === "session" && dAppsKey in changes) {
          // Removing the request that was just answered is cleanup, so the
          // approval popup must still learn that it is done. Only a new
          // request in the slot starts over.
          const nextValue: unknown = changes[dAppsKey].newValue;
          const nextRequest = storedRequestOf(nextValue);
          if (nextRequest !== undefined) {
            this.lastWrittenRequestId = nextRequest.requestId;
          }
          const keepCompleted =
            nextRequest === undefined &&
            this.approvalProcessingStatus.hasCompleted;
          this.responseData = {};
          this.canProceed = false;
          this.clearOnPermissionCallBack();
          this.approvalProcessingStatus = {
            isProcessing: false,
            hasApproved: false,
            hasCompleted: keepCompleted,
          };
          this.readDAppRequestData().catch((error: unknown) => {
            console.warn(
              "QrlWeb3Wallet: Failed to read the dApp request",
              error,
            );
          });
        }
        if (areaName === "local" && profileStorageKey("DAPPS") in changes) {
          this.refreshCurrentTab();
        }
      });
    } catch {
      // storage.onChanged unavailable. Popup-only contexts work fine
      // without it because the popup is recreated on each open.
    }
  }

  get hasDAppRequest() {
    return !!this.dAppRequestData;
  }

  get hasDAppConnected() {
    return !!this.currentTabData?.connectedAccounts.length;
  }

  async fetchCurrentTabData() {
    const generation = ++this.currentTabFetchGeneration;
    const tabs = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    const currentTab = tabs.at(0);
    const urlOrigin = originFromTabUrl(currentTab?.url);
    const connectedDApp = urlOrigin
      ? await StorageUtil.getDAppsConnectedAccountsData(urlOrigin)
      : undefined;
    if (generation !== this.currentTabFetchGeneration) return;
    this.currentTabData = {
      favIconUrl: currentTab?.favIconUrl ?? "",
      title: currentTab?.title ?? "",
      urlOrigin,
      connectedAccounts: connectedDApp?.accounts ?? [],
      connectedBlockchains: connectedDApp?.blockchains ?? [],
    };
  }

  async disconnectFromCurrentTab() {
    await StorageUtil.clearDAppsConnectedAccountsData(
      this.currentTabData?.urlOrigin,
    );
    await this.fetchCurrentTabData();
  }

  async readDAppRequestData() {
    const generation = ++this.dAppRequestReadGeneration;
    const storedDAppRequestData: unknown =
      await StorageUtil.getDAppsRequestData();
    if (generation !== this.dAppRequestReadGeneration) return;
    this.dAppRequestData = isDAppRequest(storedDAppRequestData)
      ? storedDAppRequestData
      : undefined;
  }

  /**
   * What the screen has collected for the request currently on display,
   * before the user clicks: the account and chain selections. Everything an
   * approval produces after the click goes through that run's own recorder.
   */
  addToResponseData(data: Record<string, unknown>) {
    const serializableData: unknown = getSerializableObject(data);
    if (!isRecord(serializableData)) {
      throw new Error("Invalid dApp response data");
    }
    this.responseData = { ...this.responseData, ...serializableData };
  }

  /** Merge into one approval run's own bucket. */
  private recordForRequest(
    bucketKey: string,
    data: Record<string, unknown>,
  ): void {
    const serializableData: unknown = getSerializableObject(data);
    if (!isRecord(serializableData)) {
      throw new Error("Invalid dApp response data");
    }
    this.inFlightResponseData.set(bucketKey, {
      ...(this.inFlightResponseData.get(bucketKey) ?? {}),
      ...serializableData,
    });
  }

  /** Whether this run produced anything at all for the dApp. */
  private hasRecordedResponse(bucketKey: string): boolean {
    const recorded = this.inFlightResponseData.get(bucketKey);
    return !!recorded && Object.keys(recorded).length > 0;
  }

  setCanProceed(decision: boolean) {
    this.canProceed = decision;
  }

  /**
   * Install the handler Approve runs, bound to the request id the calling
   * screen captured. A registration can land after the pending request has
   * changed (a late effect, a click on a screen being replaced), so the id
   * comes from the caller and never from whatever is on screen at the time.
   * `onPermission` refuses to approve when the two differ, and when the id
   * is missing.
   */
  setOnPermissionCallBack(
    callBack: (hasApproved: boolean, record: ResponseRecorder) => Promise<void>,
    requestId: string | undefined,
  ) {
    this.onPermissionCallBack = callBack;
    this.onPermissionCallBackBinding = { requestId };
  }

  clearOnPermissionCallBack() {
    this.onPermissionCallBack = () => Promise.resolve();
    this.onPermissionCallBackBinding = null;
  }

  setApprovalProcessingStatus(status: {
    isProcessing?: boolean;
    hasApproved?: boolean;
    hasCompleted?: boolean;
  }) {
    this.approvalProcessingStatus = {
      ...this.approvalProcessingStatus,
      ...status,
    };
    return Promise.resolve();
  }

  async onPermission(hasApproved: boolean) {
    // Everything that identifies the request is read once, at click time.
    // The callback below can run for a long time (signing, then a broadcast
    // that waits on the node), and the storage subscription swaps
    // dAppRequestData out the instant another request takes the slot.
    // Reading the id after the callback therefore used to address the
    // answer to whichever request happened to be pending by then, which
    // meant a dApp could receive the first request's transaction hash as
    // the answer to its retry.
    const requestId = this.dAppRequestData?.requestId;
    const method = this.dAppRequestData?.method ?? "";
    const bucketKey = requestId ?? "";
    // Run only a handler registered for the request on screen. A mismatch
    // means the request changed after the handler was installed, and
    // approving would run an action the user is not looking at, such as
    // signing the previous request's transaction. Fail closed and answer
    // nothing: the click was not made on the request now pending, so that
    // request is neither approved nor declined on the user's behalf and its
    // screen stays open. No handler at all keeps the old path (account
    // selection answers from responseData, and an empty approval is still
    // refused below).
    const binding = this.onPermissionCallBackBinding;
    const handlerMatchesRequest =
      binding === null ||
      (binding.requestId !== undefined && binding.requestId === requestId);
    if (!handlerMatchesRequest) {
      console.warn(
        "QrlWeb3Wallet: ignoring a click for a different request than the one pending",
        { registeredFor: binding.requestId, currentRequest: requestId },
      );
      return;
    }
    // Captured before the first await: the round trip to the worker below
    // can let another request take the slot and register its own handler,
    // and calling that one would run its action under this request's id.
    const callBack = this.onPermissionCallBack;
    const effectiveApproval = hasApproved;
    // Bound to this run for as long as it lasts, whatever the screen goes
    // on to show.
    const record: ResponseRecorder = (data) => {
      this.recordForRequest(bucketKey, data);
    };
    this.inFlightResponseData.set(bucketKey, { ...this.responseData });
    try {
      this.setApprovalProcessingStatus({
        isProcessing: true,
        hasApproved: effectiveApproval,
      }).catch((error: unknown) => {
        console.warn("QrlWeb3Wallet: Failed to update approval status", error);
      });

      // Ask the service worker whether this request is still live before
      // anything irreversible happens. It answers only while it is still
      // waiting on this exact request, which both stands its idle timeout
      // down (so it cannot answer 4001 while a broadcast is on the wire)
      // and stops this surface signing for a request the worker has
      // already given up on.
      if (!(await this.confirmRequestIsLive(requestId, effectiveApproval))) {
        // The worker has already answered or abandoned this one, so the
        // entry on screen is stale. Clearing it takes the surface back to
        // the wallet. Leaving it up would show a prompt whose buttons can
        // no longer do anything.
        try {
          await StorageUtil.clearDAppsRequestDataForRequestId(requestId);
        } catch {
          // best-effort cleanup
        }
        return;
      }

      await callBack(hasApproved, record);
      // An approval that produced nothing is a failure, and the dApp is
      // told so. The screens register their signing callback from an
      // effect while Approve is enabled from another, so a screen whose
      // callback had not arrived ran the store's no-op default and the
      // page received a truthy empty object, which the middleware turns
      // into a success carrying no signature and no hash. Every surface
      // that legitimately answers without one of its own (account
      // selection) has already filled the bucket from responseData above.
      if (effectiveApproval && !this.hasRecordedResponse(bucketKey)) {
        record({ error: approvalProducedNothingProviderError() });
      }
      const response: DAppResponseType = {
        method,
        action: EXTENSION_MESSAGES.DAPP_RESPONSE,
        hasApproved: effectiveApproval,
        requestId,
        response: this.inFlightResponseData.get(bucketKey),
      };
      // The service worker clears the pending-request slot when it takes
      // this answer, which keeps the clear ahead of the next request being
      // written. Nothing clears it from here on the success path.
      await browser.runtime.sendMessage(response);
    } catch (error) {
      console.warn(
        "QrlWeb3Wallet: Error while resolving the permission request\n",
        error,
      );
      // The answer never reached the worker, so nothing there will clear
      // the slot and the surface would keep showing a request that can no
      // longer be resolved. Scoped to this request id, so a newer one that
      // took the slot in the meantime is left alone.
      try {
        await StorageUtil.clearDAppsRequestDataForRequestId(requestId);
      } catch {
        // best-effort cleanup
      }
    } finally {
      this.inFlightResponseData.delete(bucketKey);
      // Tell the approval screen this request is done, even when cleanup
      // has already removed it from storage. Only a different request in
      // its place stops this, so the replacement's popup stays open.
      const replacedByAnotherRequest =
        (this.dAppRequestData !== undefined &&
          this.dAppRequestData.requestId !== requestId) ||
        (this.lastWrittenRequestId !== undefined &&
          this.lastWrittenRequestId !== requestId);
      if (!replacedByAnotherRequest) {
        this.setApprovalProcessingStatus({
          isProcessing: false,
          hasCompleted: true,
        }).catch((error: unknown) => {
          console.warn(
            "QrlWeb3Wallet: Failed to update approval status",
            error,
          );
        });
      }
    }
  }

  /**
   * Tell the service worker the hash of the transaction this approval is
   * about to broadcast. It arrives before the broadcast does, so a request
   * whose surface dies mid-flight can still be named in the answer and
   * watched for on chain. Best effort: a failure here leaves the broadcast
   * itself untouched.
   */
  async reportPendingTransactionHash(transactionHash: string): Promise<void> {
    const requestId = this.dAppRequestData?.requestId;
    if (requestId === undefined || !transactionHash) return;
    try {
      await browser.runtime.sendMessage({
        action: EXTENSION_MESSAGES.DAPP_REQUEST_PENDING_TRANSACTION,
        requestId,
        transactionHash,
      });
    } catch {
      // The worker falls back to answering without a hash.
    }
  }

  /**
   * Whether the service worker is still waiting on this request. A missing
   * or negative acknowledgement means the approval has already been
   * answered or abandoned there, and this surface must do no further work
   * for it.
   */
  private async confirmRequestIsLive(
    requestId: string | undefined,
    hasApproved: boolean,
  ): Promise<boolean> {
    // A request with no id predates the acknowledgement protocol, so there
    // is nothing to ask about.
    if (requestId === undefined) return true;
    try {
      const acknowledgement: unknown = await browser.runtime.sendMessage({
        action: EXTENSION_MESSAGES.DAPP_REQUEST_IN_PROGRESS,
        requestId,
        // Which way the user answered, so a surface that dies before the
        // answer arrives is reported as the rejection it was.
        hasApproved,
      });
      return isRecord(acknowledgement) && acknowledgement.accepted === true;
    } catch {
      // No listener answered, so the worker is no longer waiting on it.
      return false;
    }
  }
}

export default DAppRequestStore;
