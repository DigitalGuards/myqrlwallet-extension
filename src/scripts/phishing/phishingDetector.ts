import PhishingDetector from "eth-phishing-detect/src/detector";
import browser from "webextension-polyfill";
import { isRecord } from "@/utilities/storageGuards";
// Snapshot of MetaMask's eth-phishing-detect config, committed as served by
// PHISHING_CONFIG_URL below (last taken 2026-12-27; take a new one before a
// release). It is always in force, so the wallet has a baseline blocklist to
// consult before the dApp approval popup renders, with or without a network.
import bundledPhishingConfig from "./defaultPhishingConfig.json";
import { findHomographMatch } from "./homographCheck";
// Locally maintained QRL-ecosystem config, applied alongside whichever
// MetaMask config is in use.
import {
  PROTECTED_QRL_DOMAINS,
  QRL_ALLOWLIST_DOMAINS,
  QRL_PHISHING_CONFIG,
} from "./qrlPhishingConfig";

// The list is maintained on `main`. The repository's `master` branch, which
// this used to read, got its last change on 2024-12-13.
const PHISHING_CONFIG_URL =
  "https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json";
const PHISHING_CACHE_KEY = "PHISHING_BLOCKLIST_CACHE";
const PHISHING_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
export const PHISHING_ALARM_NAME = "QRL_PHISHING_REFRESH";

export type PhishingDetectorStatus = "ready" | "initializing" | "unavailable";

export type PhishingCheckResult = {
  isDomainPhishing: boolean;
  matchType?: string;
  matchedDomain?: string;
  detectorStatus?: PhishingDetectorStatus;
};

type PhishingConfig = {
  whitelist?: string[];
  blacklist?: string[];
  fuzzylist?: string[];
  tolerance?: number;
};

type CachedConfig = {
  config: PhishingConfig;
  timestamp: number;
  // Where the list came from. Entries written before this field existed hold
  // the `master` list and are not used.
  source: string;
};

const bundledConfig: PhishingConfig = isValidPhishingConfig(
  bundledPhishingConfig,
)
  ? bundledPhishingConfig
  : {};

type Detector = {
  hosts: InstanceType<typeof PhishingDetector>;
  blocklist: ReadonlySet<string>;
};

let detectorInstance: Detector | null = null;
let detectorStatus: PhishingDetectorStatus = "initializing";
let retryTimeoutHandle: ReturnType<typeof setTimeout> | undefined;

export function getPhishingDetectorStatus(): PhishingDetectorStatus {
  return detectorStatus;
}

async function fetchRemoteConfig(): Promise<PhishingConfig | null> {
  try {
    const response = await fetch(PHISHING_CONFIG_URL);
    if (!response.ok) return null;
    const config: unknown = await response.json();
    return isValidPhishingConfig(config) ? config : null;
  } catch (error) {
    console.warn("QrlWeb3Wallet: Failed to fetch phishing blocklist", error);
    return null;
  }
}

// Shape-checks a value before it is trusted as a phishing blocklist: a
// corrupted or hand-edited storage.local entry must be discarded before it
// ever reaches createDetector, whose own failure mode (H1) used to leave
// initializePhishingDetector() throwing and skipped the bundled fallback.
function isValidPhishingConfig(value: unknown): value is PhishingConfig {
  if (!isRecord(value)) return false;
  const isStringArrayOrUndefined = (field: unknown) =>
    field === undefined ||
    (Array.isArray(field) &&
      Array.from<unknown>(field).every((item) => typeof item === "string"));
  return (
    isStringArrayOrUndefined(value.whitelist) &&
    isStringArrayOrUndefined(value.blacklist) &&
    isStringArrayOrUndefined(value.fuzzylist) &&
    (value.tolerance === undefined ||
      (typeof value.tolerance === "number" && Number.isFinite(value.tolerance)))
  );
}

async function getCachedConfig(): Promise<CachedConfig | null> {
  try {
    const data: unknown = await browser.storage.local.get(PHISHING_CACHE_KEY);
    if (!isRecord(data)) return null;
    const cached = data[PHISHING_CACHE_KEY];
    if (
      !isRecord(cached) ||
      cached.source !== PHISHING_CONFIG_URL ||
      typeof cached.timestamp !== "number" ||
      !Number.isFinite(cached.timestamp) ||
      !isValidPhishingConfig(cached.config)
    ) {
      return null;
    }
    return {
      config: cached.config,
      timestamp: cached.timestamp,
      source: cached.source,
    };
  } catch (error) {
    console.warn(
      "QrlWeb3Wallet: Failed to read the cached phishing blocklist",
      error,
    );
    return null;
  }
}

async function setCachedConfig(config: PhishingConfig): Promise<void> {
  try {
    const cached: CachedConfig = {
      config,
      timestamp: Date.now(),
      source: PHISHING_CONFIG_URL,
    };
    await browser.storage.local.set({ [PHISHING_CACHE_KEY]: cached });
  } catch (error) {
    // Non-fatal: the freshly fetched config is still used in-memory for
    // this session even if persisting it for next time failed.
    console.warn(
      "QrlWeb3Wallet: Failed to persist the phishing blocklist cache",
      error,
    );
  }
}

// Builds the detector from two configs: MetaMask's list and our locally
// maintained QRL one. MetaMask's fuzzylist covers ethereum-ecosystem brands
// only, so without the second config a QRL-targeted lookalike domain is never
// flagged. PhishingDetector consults every config's allowlist before any
// blocklist or fuzzylist, so the order of the two entries changes nothing for
// allowlisted domains.
//
// `config` is the MetaMask list the caller managed to obtain (remote, cache,
// or the bundled snapshot). Only its blocklist is used, on top of the bundled
// one, so a list that arrives empty or cut short takes no warning away. Its
// allowlist is left out because one entry there would silence the blocklist
// and our own lookalike check for that domain. The fuzzylist belongs to the
// allowlist (every name in it is allowlisted) and comes from the same file.
function createDetector(config: PhishingConfig): Detector {
  const blocklist = new Set([
    ...(bundledConfig.blacklist ?? []),
    ...(config.blacklist ?? []),
  ]);
  const hosts = new PhishingDetector([
    {
      // A name blocked since the snapshot was taken is no longer allowed.
      allowlist: (bundledConfig.whitelist ?? []).filter(
        (name) => !blocklist.has(name),
      ),
      blocklist: [...blocklist],
      fuzzylist: bundledConfig.fuzzylist ?? [],
      tolerance: bundledConfig.tolerance ?? 3,
      name: "MetaMask",
      version: 1,
    },
    QRL_PHISHING_CONFIG,
  ]);
  return { hosts, blocklist };
}

// Some entries name one page of a shared host ("sites.google.com/view/x").
// PhishingDetector compares host names only and never matches them. An entry
// covers its page and the pages below it. The longest ones have six parts;
// the limit keeps a URL made of slashes from costing time.
const MAX_ENTRY_PARTS = 12;

function isBlockedPage(
  { hostname, pathname }: URL,
  blocklist: ReadonlySet<string>,
): boolean {
  const [host, ...path] = `${hostname}${pathname}`
    .toLowerCase()
    .split("/", MAX_ENTRY_PARTS);
  let page = host;
  for (const part of path) {
    page = `${page}/${part}`;
    if (blocklist.has(page)) return true;
  }
  return false;
}

// Never lets a bad blocklist (remote, cached, or even the bundled snapshot)
// throw out of initializePhishingDetector(): H1's failure mode was exactly
// that, which left the module-level serviceWorkerReady promise in
// serviceWorker.ts unresolved and every dApp connection waiting on it
// hanging forever.
function createDetectorSafely(config: unknown): Detector | null {
  try {
    if (!isValidPhishingConfig(config)) return null;
    return createDetector(config);
  } catch (error) {
    console.warn(
      "QrlWeb3Wallet: Failed to build the phishing detector from a blocklist",
      error,
    );
    return null;
  }
}

// Exponential-backoff retry schedule when initial fetch + cache fetch both fail
// (F-4). Avoids waiting the full 24h alarm interval before retrying.
const RETRY_DELAYS_MS = [
  30 * 1000,
  2 * 60 * 1000,
  10 * 60 * 1000,
  60 * 60 * 1000,
];
let retryAttempt = 0;

function scheduleRetry(): void {
  if (retryTimeoutHandle !== undefined) {
    clearTimeout(retryTimeoutHandle);
  }
  const delay =
    RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
  retryTimeoutHandle = setTimeout(() => {
    retryAttempt += 1;
    void initializePhishingDetector();
  }, delay);
}

/**
 * Builds (or rebuilds) the phishing detector. Never rejects (H1): every
 * source it can draw a blocklist from - a fresh remote fetch, the
 * persistent cache, and the bundled snapshot - is validated and guarded
 * independently, so a bad response or a corrupted cache entry simply falls
 * through to the next source, with the function itself never throwing.
 * serviceWorker.ts awaits this before resolving serviceWorkerReady, and a
 * rejection there would leave every dApp connection waiting on that
 * promise hanging forever.
 */
export async function initializePhishingDetector(): Promise<void> {
  if (detectorInstance === null) {
    detectorStatus = "initializing";
  }
  const cached = await getCachedConfig();
  const isCacheStale =
    !cached || Date.now() - cached.timestamp > PHISHING_CACHE_TTL;

  if (isCacheStale) {
    const remoteConfig = await fetchRemoteConfig();
    if (remoteConfig) {
      const detector = createDetectorSafely(remoteConfig);
      if (detector) {
        await setCachedConfig(remoteConfig);
        detectorInstance = detector;
        detectorStatus = "ready";
        retryAttempt = 0;
        return;
      }
    }
  }

  if (cached?.config) {
    const detector = createDetectorSafely(cached.config);
    if (detector) {
      detectorInstance = detector;
      detectorStatus = "ready";
      retryAttempt = 0;
      return;
    }
  }

  // Remote fetch and persistent cache were both unavailable, invalid, or
  // failed to build a detector. Fall back to the bundled snapshot so a
  // baseline blocklist is available whenever possible, then schedule a
  // retry to refresh against the live upstream.
  const fallbackDetector = createDetectorSafely(bundledPhishingConfig);
  if (fallbackDetector) {
    detectorInstance = fallbackDetector;
    detectorStatus = "ready";
  } else {
    // Every source failed to even build a detector. The bundled snapshot
    // getting here should be effectively impossible in practice; nothing
    // above may throw regardless of how it happens. checkDomain() already
    // fails open when detectorInstance is null and reports this status, so
    // dApp approval still gets a real answer, with the degraded state
    // visible for the UI to warn on: the result never implies a clean
    // check on its own.
    detectorInstance = null;
    detectorStatus = "unavailable";
  }
  scheduleRetry();
}

export function checkDomain(url: string): PhishingCheckResult {
  if (!detectorInstance) {
    // Surface degraded state to the UI so the dApp request popup can warn the
    // user that phishing detection is unavailable. A result carrying this
    // status implies nothing about the domain on its own (F-4).
    return { isDomainPhishing: false, detectorStatus };
  }

  try {
    const address = new URL(url);
    const { hostname } = address;

    if (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1"
    ) {
      return { isDomainPhishing: false, detectorStatus };
    }

    const result = detectorInstance.hosts.check(hostname);

    // An allowlist pass is authoritative, in either config.
    if (result.type === "allowlist") {
      return {
        isDomainPhishing: false,
        matchType: result.type,
        matchedDomain: result.match,
        detectorStatus,
      };
    }

    // Every verdict the detector reaches is taken as it stands. A copy of a
    // protected label under another public suffix (zondscan.io, theqrl.net)
    // scores distance 0 on the fuzzylist and is phishing: the real sibling
    // registrations are named in the allowlist above, which the detector
    // consulted first.
    if (result.result) {
      return {
        isDomainPhishing: true,
        matchType: result.type,
        matchedDomain: result.match,
        detectorStatus,
      };
    }

    if (isBlockedPage(address, detectorInstance.blocklist)) {
      return { isDomainPhishing: true, matchType: "blocklist", detectorStatus };
    }

    // Nothing the levenshtein path can decide. The hostname the URL parser
    // handed us is already punycoded, so a Unicode lookalike only becomes
    // visible after decoding and folding confusables. This is also what
    // catches a homograph that swapped the public suffix as well, where the
    // fuzzylist only ever sees an xn-- string.
    const homograph = findHomographMatch(
      hostname,
      PROTECTED_QRL_DOMAINS,
      QRL_ALLOWLIST_DOMAINS,
    );
    if (homograph !== null) {
      return {
        isDomainPhishing: true,
        matchType: "homograph",
        matchedDomain: homograph.matchedDomain,
        detectorStatus,
      };
    }

    return { isDomainPhishing: false, detectorStatus };
  } catch {
    return { isDomainPhishing: false, detectorStatus };
  }
}

export async function setupPhishingRefreshAlarm(): Promise<void> {
  // Browser implementations can return a promise despite the older void typing.
  const alarms: {
    create: (
      name: string,
      alarmInfo: browser.Alarms.CreateAlarmInfoType,
    ) => void | Promise<void>;
  } = browser.alarms;
  await alarms.create(PHISHING_ALARM_NAME, {
    periodInMinutes: 24 * 60,
  });
}

export async function handlePhishingRefreshAlarm(): Promise<void> {
  await initializePhishingDetector();
}
