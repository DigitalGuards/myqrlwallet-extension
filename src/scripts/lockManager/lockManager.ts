import { walletSessionStorage } from "@/utilities/profileStorage";
import StorageUtil, {
  KeystoreStorageCorruptError,
  LockState,
} from "@/utilities/storageUtil";
import type { KeyStore } from "@theqrl/web3";
import { DEFAULT_AUTO_LOCK_MINUTES } from "@/configuration/autoLockConfig";
import { encryptKeystore } from "@/crypto/keystoreCrypto";
import { getMnemonicFromHexSeed } from "@/functions/getMnemonicFromHexSeed";
import { isQrlAddress } from "@/utilities/addressUtil";
import { isRecord } from "@/utilities/storageGuards";
import { withKeystoresLock } from "@/utilities/storageLock";
import { isNamedMessage } from "../utils/messageGuards";
import { EXTENSION_MESSAGES } from "../constants/streamConstants";
import { setWalletLockedForDAppNotifications } from "../utils/dAppAccountNotifications";
import { isTrustedExtensionSender } from "../utils/trustedSender";
import browser from "webextension-polyfill";

type MessageType = {
  name: string;
  data?: unknown;
};

// Browser versions expose synchronous and promise-returning alarm creation.
const alarms: {
  create: (
    name: string,
    info: browser.Alarms.CreateAlarmInfoType,
  ) => void | Promise<void>;
} = browser.alarms;

// ENCRYPT_ACCOUNT payload. `password` is optional and is only ever sent by
// first-run onboarding, the one caller that has a password the worker does
// not hold yet. Every in-wallet caller omits it, and the worker encrypts
// with the password it already holds from the unlock session, so the
// plaintext stays inside the worker.
export type EncryptAccountType = {
  seed: string;
  password?: string;
};

export type DecryptedKeyType = {
  address: string;
  mnemonicPhrases: string;
};

// SET_DECRYPTED_KEYS payload: keys are stored alongside the wallet password
// so the SW can re-encrypt new accounts during the unlock session. Both
// fields live in memory only - see the class doc comment below.
export type SetDecryptedKeysPayload = {
  keys: DecryptedKeyType[];
  walletPassword: string;
};

const isDecryptedKey = (value: unknown): value is DecryptedKeyType =>
  isRecord(value) &&
  typeof value.address === "string" &&
  typeof value.mnemonicPhrases === "string";

const isEncryptAccount = (value: unknown): value is EncryptAccountType =>
  isRecord(value) &&
  typeof value.seed === "string" &&
  (value.password === undefined || typeof value.password === "string");

export const LOCK_MANAGER_MESSAGES = {
  PORT: "LOCK_MANGER_PORT",
  IS_LOCK_MANAGER_READY: "IS_LOCK_MANAGER_READY",
  IS_LOCKED: "LOCK_MANAGER_IS_LOCKED",
  ENCRYPT_ACCOUNT: "ENCRYPT_ACCOUNT",
  LOCK: "LOCK_MANAGER_LOCK",
  LOCK_MANAGER_KEEP_LIVE: "LOCK_MANAGER_KEEP_LIVE",
  // Returns exactly one account's decrypted key. Signing flows (and
  // getMnemonicPhrases) use this so a page that only ever needs one
  // account's mnemonic per signature is never handed the rest of the
  // wallet's.
  GET_DECRYPTED_KEY_FOR_ADDRESS: "GET_DECRYPTED_KEY_FOR_ADDRESS",
  // Availability probe only: answers whether an unlock session with a
  // usable wallet password is live. The password itself never leaves this
  // worker; ENCRYPT_ACCOUNT uses the held copy in place.
  HAS_WALLET_PASSWORD: "HAS_WALLET_PASSWORD",
  SET_DECRYPTED_KEYS: "SET_DECRYPTED_KEYS",
  REMOVE_ACCOUNT_KEY: "LOCK_MANAGER_REMOVE_ACCOUNT_KEY",
  RESET_WALLET: "LOCK_MANAGER_RESET_WALLET",
  UPDATE_AUTO_LOCK: "LOCK_MANAGER_UPDATE_AUTO_LOCK",
  SEND_TX_NOTIFICATION: "SEND_TX_NOTIFICATION",
  // A throttled ping the open surfaces send on pointer/keyboard/focus
  // activity, purely so the auto-lock timer can tell "the user is actively
  // using an open surface" apart from automated traffic (keep-alive ticks,
  // IS_LOCKED polling, background notifications). Carries no data.
  USER_ACTIVITY: "LOCK_MANAGER_USER_ACTIVITY",
} as const;

// Message names that represent a deliberate user action or a user-initiated
// write, and therefore postpone the inactivity auto-lock. Everything else -
// reads (GET_*, HAS_*, IS_LOCKED), automated background traffic (the keep-alive
// interval's session write, SEND_TX_NOTIFICATION), and unrelated messages
// this listener merely overhears - must NOT postpone it, or the wallet
// never locks while any surface is left open. See lockManagerListener()
// below for the dApp approval/rejection exception, which is keyed by its
// own `action` field.
// Every message name lockManagerListener answers. A name outside this set
// gets a synchronous undefined, which leaves the reply to whichever listener
// the sender is actually waiting on.
const HANDLED_MESSAGE_NAMES: ReadonlySet<string> = new Set([
  LOCK_MANAGER_MESSAGES.IS_LOCKED,
  LOCK_MANAGER_MESSAGES.SET_DECRYPTED_KEYS,
  LOCK_MANAGER_MESSAGES.REMOVE_ACCOUNT_KEY,
  LOCK_MANAGER_MESSAGES.RESET_WALLET,
  LOCK_MANAGER_MESSAGES.LOCK,
  LOCK_MANAGER_MESSAGES.UPDATE_AUTO_LOCK,
  LOCK_MANAGER_MESSAGES.GET_DECRYPTED_KEY_FOR_ADDRESS,
  LOCK_MANAGER_MESSAGES.HAS_WALLET_PASSWORD,
  LOCK_MANAGER_MESSAGES.ENCRYPT_ACCOUNT,
  LOCK_MANAGER_MESSAGES.USER_ACTIVITY,
]);

const AUTO_LOCK_ACTIVITY_MESSAGE_NAMES: ReadonlySet<string> = new Set([
  LOCK_MANAGER_MESSAGES.SET_DECRYPTED_KEYS,
  LOCK_MANAGER_MESSAGES.ENCRYPT_ACCOUNT,
  LOCK_MANAGER_MESSAGES.UPDATE_AUTO_LOCK,
  LOCK_MANAGER_MESSAGES.REMOVE_ACCOUNT_KEY,
  LOCK_MANAGER_MESSAGES.USER_ACTIVITY,
]);

/**
 * The lock manager, which is part of the extension service worker handles lock related data and functions.
 *
 * IMPORTANT: CPU-heavy keystore decryption (argon2id) is performed in the
 * popup's worker pool, NOT in the service worker.  The popup sends the
 * resulting keys to the SW via the SET_DECRYPTED_KEYS message so that the SW
 * only stores them in memory.  This avoids Chrome killing the SW mid-decrypt.
 * The one KDF the SW does run itself is encryptAccount (new account
 * create/import); it goes through the hash-wasm-backed encryptKeystore, ~2 s
 * instead of the ~20 s the pure-JS KDF took.
 *
 * No secret ever leaves this in-memory state (decryptedKeys, walletPassword)
 * for storage.session or anywhere else. Earlier versions kept a plaintext
 * key backup there so the wallet could self-heal across a service-worker
 * restart without asking the user to unlock again; current MetaMask (as of
 * v13.50.0) does not do this either - it removed its equivalent session key
 * cache in 2023 (upstream PR #21672) and simply locks on a worker restart,
 * matching what this class now does. A worker that starts with no keys in
 * memory is locked, full stop; see startKeepAliveInterval() for how it
 * stays alive for as long as it can while unlocked instead.
 */
class LockManager {
  private decryptedKeys?: DecryptedKeyType[];
  // Held in memory only. Separating the password from `decryptedKeys`
  // reduces blast radius if either store leaks.
  private walletPassword?: string;
  readonly AUTO_LOCK_ALARM = "QRL_AUTO_LOCK";
  // Key an old build may have left behind in storage.session before secrets
  // were removed from it entirely; see scrubLegacySessionSecrets().
  private readonly LEGACY_SESSION_KEYS_KEY = "_LM_CACHED_KEYS";

  // Chrome shuts an idle MV3 service worker down ~30s after its last
  // extension event; a storage.session write counts as one. Writing a
  // fresh timestamp on this interval, while unlocked, keeps the worker (and
  // the in-memory keys/password) alive for as long as any surface needs it.
  //
  // 10s leaves a 3x safety margin under the 30s floor: even a tick delayed
  // by CPU contention for a full extra interval still lands with 10-20s to
  // spare. Current MetaMask writes its equivalent session ping every 2s,
  // 5x more often; that number most likely reflects worst-case telemetry
  // from a far larger install base than this wallet has. Absent that data,
  // a wider-but-still-comfortable margin trades a small amount of restart
  // risk (only reachable under sustained, severe event-loop starvation)
  // for meaningfully less chatter on a worker that has nothing else
  // keeping it warm.
  readonly KEEP_ALIVE_INTERVAL_MS = 10_000;
  private keepAliveIntervalId?: ReturnType<typeof setInterval>;

  /**
   * Starts the in-worker keep-alive interval if it is not already running.
   * Idempotent, so every path that can populate `decryptedKeys`
   * (setDecryptedKeys, the single chokepoint below) can call it
   * unconditionally.
   */
  startKeepAliveInterval(): void {
    if (this.keepAliveIntervalId !== undefined) return;
    this.keepAliveIntervalId = setInterval(() => {
      this.keepAliveTick().catch((error: unknown) => {
        console.warn("QrlWeb3Wallet: Keep-alive tick failed", error);
      });
    }, this.KEEP_ALIVE_INTERVAL_MS);
  }

  stopKeepAliveInterval(): void {
    if (this.keepAliveIntervalId !== undefined) {
      clearInterval(this.keepAliveIntervalId);
      this.keepAliveIntervalId = undefined;
    }
  }

  /** True while the keep-alive interval is running, for tests. */
  isKeepAliveIntervalRunning(): boolean {
    return this.keepAliveIntervalId !== undefined;
  }

  private hasDecryptedKeys(): boolean {
    return this.decryptedKeys !== undefined;
  }

  /**
   * One keep-alive tick: defensively recreates the auto-lock alarm if it is
   * missing while unlocked (guards the gap where an alarm fires during a
   * still-cold start; see serviceWorker.ts's synchronous top-level
   * listener for the primary fix), then writes the session timestamp that
   * keeps the worker alive.
   *
   * Re-checks `decryptedKeys` after every await: a concurrent lock() or
   * resetWallet() can complete while this is still resolving, and touching
   * the auto-lock alarm or writing a fresh keep-alive timestamp for a
   * wallet that is no longer unlocked would be wrong. Detects that itself
   * and stops the interval the moment it finds the wallet locked.
   */
  private async keepAliveTick(): Promise<void> {
    if (!this.hasDecryptedKeys()) {
      this.stopKeepAliveInterval();
      return;
    }

    // "auto-lock: Never" has nothing here to defend against - skip the
    // alarm read/create work on every tick and go straight to the
    // keep-alive write.
    const settings = await StorageUtil.getSettings();
    if (!this.hasDecryptedKeys()) {
      this.stopKeepAliveInterval();
      return;
    }
    const autoLockMinutes =
      settings.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES;
    if (autoLockMinutes > 0) {
      const existingAutoLockAlarm = await browser.alarms.get(
        this.AUTO_LOCK_ALARM,
      );
      if (!this.hasDecryptedKeys()) {
        this.stopKeepAliveInterval();
        return;
      }
      if (!existingAutoLockAlarm) {
        await alarms.create(this.AUTO_LOCK_ALARM, {
          delayInMinutes: autoLockMinutes,
        });
        if (!this.hasDecryptedKeys()) {
          this.stopKeepAliveInterval();
          return;
        }
      }
    }

    // Write to session storage to keep the SW alive. Never anything but a
    // timestamp - see the class doc comment.
    await walletSessionStorage.set({ keepAlive: Date.now() });
  }

  /**
   * Best-effort cleanup of the plaintext key backup an older build may
   * have left in storage.session before secrets were removed from it
   * entirely. Called once at service-worker startup (serviceWorker.ts).
   * storage.session already clears on browser close, so this only matters
   * within a single browser session that started before an upgrade.
   */
  async scrubLegacySessionSecrets(): Promise<void> {
    try {
      await walletSessionStorage.remove(this.LEGACY_SESSION_KEYS_KEY);
    } catch {
      // Best effort - nothing to scrub if session storage is not available.
    }
  }

  /**
   * Locking is the one path every other surface's state has to trust, so
   * the LOCKED timestamp is written first, durably, before anything else.
   * The in-memory keys and the password are cleared even when that write
   * fails: a lock that cannot be recorded must still lock. The error is
   * passed on to the caller after the cleanup.
   * Safe to call on an already-locked wallet: clearing already-undefined
   * keys and an already-cleared alarm are both no-ops.
   */
  async lock(): Promise<void> {
    try {
      await StorageUtil.updateLockStateTimeStamp(LockState.LOCKED);
    } catch (error) {
      this.clearDecryptedKeys();
      this.walletPassword = undefined;
      // The write error is the one the caller needs; an alarm error on
      // this path must not replace it.
      await this.clearAutoLockAlarm().catch(() => undefined);
      throw error;
    }
    this.clearDecryptedKeys();
    this.walletPassword = undefined;
    await this.clearAutoLockAlarm();
  }

  /**
   * Drop one account's decrypted key from memory. With no session backup to
   * keep in sync, this is now just an in-memory filter; a locked wallet
   * (nothing in memory) has nothing to scrub.
   */
  removeAccountKey(accountAddress: string): { success: true } {
    const target = accountAddress.toLowerCase();
    if (this.decryptedKeys === undefined) {
      return { success: true };
    }
    this.setDecryptedKeys(
      this.decryptedKeys.filter((key) => key.address.toLowerCase() !== target),
    );
    return { success: true };
  }

  /**
   * Factory reset, authoritative in the worker: in-memory keys, the wallet
   * password, all of session storage (pending dApp-request data lives
   * there too), the auto-lock alarm and keep-alive interval, and finally
   * all local storage.
   *
   * The LOCKED timestamp is written *after* the wipe. readLockState uses
   * it to confirm an intentional lock; if the wipe erased that marker, a
   * peer surface reading a blank timestamp would have nothing to compare
   * against.
   */
  async resetWallet(): Promise<{ success: true }> {
    this.clearDecryptedKeys();
    this.walletPassword = undefined;
    await walletSessionStorage.clear();
    await this.clearAutoLockAlarm();
    await StorageUtil.clearAllData();
    await StorageUtil.updateLockStateTimeStamp(LockState.LOCKED);
    return { success: true };
  }

  async setupAutoLockAlarm(): Promise<void> {
    const settings = await StorageUtil.getSettings();
    const minutes = settings.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES;
    if (minutes > 0) {
      await alarms.create(this.AUTO_LOCK_ALARM, {
        delayInMinutes: minutes,
      });
    } else {
      await this.clearAutoLockAlarm();
    }
  }

  async clearAutoLockAlarm(): Promise<void> {
    await browser.alarms.clear(this.AUTO_LOCK_ALARM);
  }

  async handleAutoLockAlarm(): Promise<void> {
    // lock() writes the LOCKED timestamp itself, first, before anything
    // else - no need to duplicate the write here.
    await this.lock();
  }

  /**
   * A cold worker (or one that has never been unlocked this browser
   * session) always has `decryptedKeys === undefined`, so this reports
   * locked without any restore step: nothing outside this class's own
   * memory can answer otherwise any more.
   */
  async isLocked(): Promise<{
    isLocked: boolean;
    hasPasswordSet: boolean;
  }> {
    let keyStores: KeyStore[];
    try {
      keyStores = await StorageUtil.getKeystores();
    } catch (error) {
      if (!(error instanceof KeystoreStorageCorruptError)) throw error;
      // Keep the lock screen and its explicit recovery action reachable.
      this.clearDecryptedKeys();
      this.walletPassword = undefined;
      return { isLocked: true, hasPasswordSet: true };
    }
    const accounts = await StorageUtil.getStoredAccounts();

    // Accounts listed with no keystore. Onboarding now stores its first
    // account and keystore in one write (encryptAccount), so current
    // builds never produce this state; a wallet set up by an older build
    // that wrote the account pointer first can still be in it, when the
    // browser closed before the keystore landed (L2, PR #71 audit).
    // Such a wallet never had keys in memory to clear, so this answers
    // from memory as before. hasPasswordSet reports true: an account pointer
    // already exists, and reporting false here would route every open
    // surface's LockPassword screen into onboarding over that account.
    // lockStore.unlock() fails closed against zero keystores regardless of
    // this flag - see its own `if (!keyStores.length) return "failed"`
    // guard - and the lock screen's "Reset the wallet" action is always
    // there as an escape hatch. CreateAccount.tsx and ImportAccount.tsx
    // persist the keystore first and never run against an empty wallet,
    // so neither can produce this state.
    if (accounts.length > 0 && keyStores.length === 0) {
      return {
        isLocked: this.decryptedKeys === undefined,
        hasPasswordSet: true,
      };
    }

    const hasPasswordSet = keyStores.length > 0 && accounts.length > 0;
    if (!hasPasswordSet) {
      // Both empty: a genuine first-run / factory-reset state. Drop any
      // in-memory keys but do NOT wipe persistent storage from a query
      // path - the popup's onboarding flow will guide the user. An
      // explicit factory-reset action lives in settings for intentional
      // wipes.
      this.clearDecryptedKeys();
      this.walletPassword = undefined;
    }
    return {
      isLocked: this.decryptedKeys === undefined,
      hasPasswordSet,
    };
  }

  /**
   * Accept pre-decrypted keys and the wallet password from the popup. The
   * popup performs the CPU-heavy decrypt, then sends the results here; both
   * fields are required, since a key without a usable password to
   * re-encrypt with is not a state this class accepts any more (there is
   * no recovery path that sends keys alone - see the F1/N8 history in
   * SessionPasswordPrompt.tsx for why that used to exist).
   */
  setDecryptedKeysFromPopup(payload: unknown): void {
    if (!isRecord(payload) || !Array.isArray(payload.keys)) {
      throw new Error("Invalid decrypted keys payload");
    }
    const keys: unknown[] = Array.from(payload.keys);
    const { walletPassword } = payload;
    if (keys.some((key) => !isRecord(key) || !isQrlAddress(key.address))) {
      throw new Error("Refusing to cache a key with an invalid QIP-55 address");
    }
    if (!keys.every(isDecryptedKey)) {
      throw new Error("Refusing to cache a key with invalid mnemonic phrases");
    }
    if (typeof walletPassword !== "string" || !walletPassword) {
      throw new Error(
        "Refusing to cache decrypted keys without a wallet password",
      );
    }
    this.walletPassword = walletPassword;
    this.setDecryptedKeys(
      Array.from(
        new Map(
          keys.map((item) => [item.address.toLowerCase(), item]),
        ).values(),
      ),
    );
  }

  /**
   * Encrypt and persist one new account's seed.
   *
   * The password is optional. First-run onboarding supplies the one the
   * user just typed, at a point where this worker holds none yet, and its
   * account is stored and made active in the same write as its keystore.
   * In-wallet create/import omit it, and the password the unlock session
   * already put in this class's memory is used in place, so the plaintext
   * stays here.
   *
   * The derivation takes seconds, and the wallet can be locked or get
   * another password in that time. The keystore is stored only when it was
   * encrypted under the password the wallet has at that moment; otherwise
   * it is encrypted again with the current one.
   */
  async encryptAccount(accountData: unknown): Promise<void> {
    if (!isEncryptAccount(accountData)) {
      throw new Error("Invalid account encryption payload");
    }
    const { password: rawPassword, seed } = accountData;
    const explicitPassword = rawPassword
      ? rawPassword.normalize("NFC")
      : undefined;
    let isStored = false;
    while (!isStored) {
      const password = explicitPassword ?? this.walletPassword;
      // Never persist a keystore under an empty password: the Argon2id KDF
      // accepts "" and the ciphertext is then trivially recomputable from the
      // cleartext salt stored beside it. An absent payload password with no
      // session password behind it lands here too, which is the locked-worker
      // case the calling surface re-arms from.
      if (!password) {
        throw new Error("Refusing to encrypt an account without a password");
      }
      const encryptedKeyStore = await encryptKeystore(seed, password);
      isStored = await withKeystoresLock(() =>
        this.storeNewAccount(
          encryptedKeyStore,
          seed,
          password,
          explicitPassword !== undefined,
        ),
      );
    }
  }

  /**
   * Store one encrypted account and add its key to memory. Runs inside the
   * keystores lock. Returns false, with nothing stored, when the wallet no
   * longer has the password this account was encrypted under.
   */
  private async storeNewAccount(
    encryptedKeyStore: KeyStore,
    seed: string,
    password: string,
    isFirstRun: boolean,
  ): Promise<boolean> {
    if (!isFirstRun && this.walletPassword !== password) return false;
    // This list is written back whole, so it is read here, after the
    // derivation: a copy taken before it would drop the key of another
    // account added in the meantime.
    const keystores = await StorageUtil.getKeystores();
    const updatedKeyStores = Array.from(
      new Map(
        [...keystores, encryptedKeyStore].map((item) => [
          item.address.toLowerCase(),
          item,
        ]),
      ).values(),
    );
    if (isFirstRun) {
      // First-run onboarding: the account and the key that unlocks it land
      // in one storage write. Written apart, a browser closed in between
      // left a wallet that listed the account and refused the password.
      await StorageUtil.setKeystoresWithActiveAccount(
        updatedKeyStores,
        encryptedKeyStore.address,
      );
    } else {
      await StorageUtil.setKeystores(updatedKeyStores);
    }
    // Add the new account key directly to in-memory keys. This keeps the
    // worker responsive while preserving the existing decrypted keys.
    const newKey: DecryptedKeyType = {
      address: encryptedKeyStore.address,
      mnemonicPhrases: getMnemonicFromHexSeed(seed),
    };
    if (isFirstRun) {
      this.walletPassword = password;
    } else if (this.walletPassword !== password) {
      // Locked while the write ran. The account is stored, and a locked
      // worker takes no key.
      return true;
    }
    const existingKeys = this.decryptedKeys ?? [];
    this.setDecryptedKeys(
      Array.from(
        new Map(
          [...existingKeys, newKey].map((item) => [
            item.address.toLowerCase(),
            item,
          ]),
        ).values(),
      ),
    );
    return true;
  }

  /**
   * Single chokepoint for populating in-memory keys: starts the keep-alive
   * interval unconditionally (idempotent) so every path that can make the
   * wallet go from locked to unlocked - a fresh unlock, a recovered
   * mid-flow re-arm, or the first account created during onboarding -
   * keeps the worker alive the same way.
   */
  private setDecryptedKeys(decryptedKeys: DecryptedKeyType[]): void {
    this.decryptedKeys = decryptedKeys;
    // The dApp account-notification stream mirrors the lock state so it can
    // answer synchronously from its storage listener. Both chokepoints push
    // it, so the mirror cannot drift from decryptedKeys.
    setWalletLockedForDAppNotifications(false);
    this.startKeepAliveInterval();
  }

  /**
   * Availability probe behind the HAS_WALLET_PASSWORD message: true only
   * while the wallet is unlocked and a usable password is held. Reads the
   * in-memory fields directly and never throws, so a caller asking "does
   * the user have to unlock again first?" gets a plain answer and the
   * password itself stays in this class.
   */
  hasWalletPassword(): boolean {
    return this.decryptedKeys !== undefined && Boolean(this.walletPassword);
  }

  getDecryptedKeys(): DecryptedKeyType[] {
    if (!this.decryptedKeys) {
      this.clearDecryptedKeys();
      throw new Error("MyQRLWallet is locked");
    }
    return this.decryptedKeys;
  }

  /**
   * Returns exactly one account's decrypted key (F4/phase 1 of moving
   * toward a background-only keyring: signing still runs in the calling
   * surface for now, but no longer needs every other account's mnemonic to
   * do it).
   */
  getDecryptedKeyForAddress(address: string): DecryptedKeyType {
    const keys = this.getDecryptedKeys();
    const target = address.toLowerCase();
    const match = keys.find((key) => key.address.toLowerCase() === target);
    if (!match) {
      throw new Error("No decrypted key found for this account");
    }
    return match;
  }

  /**
   * Single chokepoint for dropping in-memory keys: stops the keep-alive
   * interval unconditionally (idempotent) so every path that can lock the
   * wallet - lock(), resetWallet(), isLocked()'s no-password-set branch,
   * or getDecryptedKeys() finding nothing - leaves nothing keeping the
   * worker warm for a wallet with nothing left to protect.
   */
  private clearDecryptedKeys(): void {
    this.decryptedKeys = undefined;
    setWalletLockedForDAppNotifications(true);
    this.stopKeepAliveInterval();
  }

  /**
   * Synchronous by design. See the comment on the early return below: an
   * async listener answers every message it overhears.
   */
  lockManagerListener = (
    message: unknown,
    sender?: browser.Runtime.MessageSender,
  ): Promise<unknown> | undefined => {
    // Fail closed: only this extension's own UI may reach decrypted keys or
    // the wallet password. isTrustedExtensionSender rejects an undefined
    // sender, another extension, and a content script running with the
    // page's origin.
    if (!isTrustedExtensionSender(sender) || !isRecord(message)) {
      return undefined;
    }

    // Answer synchronously with undefined for anything this listener does
    // not own. browser.runtime.onMessage delivers one reply per message and
    // the first listener that returns a promise supplies it, so an async
    // function here would answer every extension-page message in the
    // browser and steal the reply from the listener the sender is actually
    // waiting on (the dApp approval middleware's in-progress acknowledgement
    // is exactly such a message).
    const isHandledName =
      isNamedMessage(message) && HANDLED_MESSAGE_NAMES.has(message.name);
    const isApprovalActivity =
      message.action === EXTENSION_MESSAGES.DAPP_RESPONSE;
    if (!isHandledName) {
      if (isApprovalActivity) {
        // A deliberate user action, so it postpones the auto-lock. The reply
        // belongs to whoever owns this message.
        this.postponeAutoLockForUserActivity().catch((error: unknown) => {
          console.warn(
            "QrlWeb3Wallet: Auto-lock activity update failed",
            error,
          );
        });
      }
      return undefined;
    }
    return this.handleOwnMessage(message);
  };

  /**
   * The body of lockManagerListener for messages this class owns. Split out
   * so the listener itself can stay synchronous for everything else.
   */
  private async handleOwnMessage(message: MessageType): Promise<unknown> {
    let result: unknown;
    if (message.name === LOCK_MANAGER_MESSAGES.IS_LOCKED) {
      result = await this.isLocked();
    } else if (message.name === LOCK_MANAGER_MESSAGES.SET_DECRYPTED_KEYS) {
      // The popup decrypted the keystores locally and is sending us the results.
      this.setDecryptedKeysFromPopup(
        message.data ?? { keys: [], walletPassword: "" },
      );
      await this.setupAutoLockAlarm();
      result = { success: true };
    } else if (message.name === LOCK_MANAGER_MESSAGES.REMOVE_ACCOUNT_KEY) {
      result = this.removeAccountKey(
        typeof message.data === "string" ? message.data : "",
      );
    } else if (message.name === LOCK_MANAGER_MESSAGES.RESET_WALLET) {
      result = await this.resetWallet();
    } else if (message.name === LOCK_MANAGER_MESSAGES.LOCK) {
      await this.lock();
    } else if (message.name === LOCK_MANAGER_MESSAGES.UPDATE_AUTO_LOCK) {
      await this.setupAutoLockAlarm();
      result = { success: true };
    } else if (
      message.name === LOCK_MANAGER_MESSAGES.GET_DECRYPTED_KEY_FOR_ADDRESS
    ) {
      result = this.getDecryptedKeyForAddress(
        typeof message.data === "string" ? message.data : "",
      );
    } else if (message.name === LOCK_MANAGER_MESSAGES.HAS_WALLET_PASSWORD) {
      // A boolean, and only a boolean. No message carries the wallet
      // password out of this worker.
      result = { hasPassword: this.hasWalletPassword() };
    } else if (message.name === LOCK_MANAGER_MESSAGES.ENCRYPT_ACCOUNT) {
      await this.encryptAccount(message.data ?? {});
    } else if (message.name === LOCK_MANAGER_MESSAGES.USER_ACTIVITY) {
      result = { success: true };
    }

    // Only a deliberate user action or user-initiated write postpones the
    // inactivity auto-lock: the allow-list above. Everything else this
    // listener handles - reads (IS_LOCKED, GET_*, HAS_*) and automated
    // background traffic - leaves the timer alone. The dApp
    // approval/rejection response postpones it too, from the early return
    // in lockManagerListener, since it carries an `action` field in place of
    // a name.
    if (AUTO_LOCK_ACTIVITY_MESSAGE_NAMES.has(message.name)) {
      await this.postponeAutoLockForUserActivity();
    }

    return result;
  }

  /** Postpone the inactivity auto-lock, when there is a session to hold. */
  private async postponeAutoLockForUserActivity(): Promise<void> {
    if (this.decryptedKeys === undefined) return;
    await this.setupAutoLockAlarm();
  }
}

export default new LockManager();
