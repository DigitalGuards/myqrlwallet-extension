import { V3_STORAGE_PREFIX } from "@/configuration/releaseProfile";
import { mockedStore } from "@/__mocks__/mockedStore";
import { StoreProvider } from "@/stores/store";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toChecksumAddress } from "@theqrl/wallet.js";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * First-run setup against the real StorageUtil and LockManager, over an
 * in-memory storage.local that records every write. A browser closed at any
 * moment keeps exactly the writes that landed before it, so every recorded
 * snapshot is a state a user can wake up to: each one must hold both the
 * account and its encrypted key, or neither.
 */

const localStore = new Map<string, unknown>();
const snapshots: Map<string, unknown>[] = [];
const { mockEncrypt } = vi.hoisted(() => ({
  mockEncrypt: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("webextension-polyfill", () => ({
  __esModule: true,
  default: {
    storage: {
      local: {
        get: vi.fn((key: string | null) =>
          Promise.resolve(
            key === null
              ? Object.fromEntries(localStore)
              : localStore.has(key)
                ? { [key]: localStore.get(key) }
                : {},
          ),
        ),
        set: vi.fn((data: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(data)) {
            localStore.set(key, structuredClone(value));
          }
          snapshots.push(new Map(localStore));
          return Promise.resolve();
        }),
        remove: vi.fn((key: string | string[]) => {
          for (const item of Array.isArray(key) ? key : [key])
            localStore.delete(item);
          snapshots.push(new Map(localStore));
          return Promise.resolve();
        }),
      },
      session: {
        get: vi.fn(() => Promise.resolve({})),
        set: vi.fn(() => Promise.resolve()),
        remove: vi.fn(() => Promise.resolve()),
      },
    },
    alarms: {
      create: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve(true)),
      get: vi.fn(() => Promise.resolve(undefined)),
    },
    runtime: { id: "mock-extension-id" },
  },
}));

vi.mock("@/crypto/keystoreCrypto", () => ({
  encryptKeystore: mockEncrypt,
}));
vi.mock("@/functions/getMnemonicFromHexSeed", () => ({
  getMnemonicFromHexSeed: vi.fn(() => "mocked mnemonic"),
}));
vi.mock(
  "@/components/QrlWeb3Wallet/ScreenLoader/Lock/LockPassword/Onboarding/Welcome/Welcome",
  () => ({
    default: ({ selectStep }: { selectStep: (step: string) => void }) => (
      <button
        onClick={() => {
          selectStep("SET_PASSWORD");
        }}
      >
        start setup
      </button>
    ),
  }),
);
vi.mock(
  "@/components/QrlWeb3Wallet/ScreenLoader/Lock/LockPassword/Onboarding/LockPasswordSetup/LockPasswordSetup",
  () => ({
    default: ({
      selectStep,
      setNewPassword,
    }: {
      selectStep: (step: string) => void;
      setNewPassword: (password: string) => void;
    }) => (
      <button
        onClick={() => {
          setNewPassword("test-only-password");
          selectStep("ADD_OR_IMPORT_ACCOUNT");
        }}
      >
        set password
      </button>
    ),
  }),
);
vi.mock(
  "@/components/QrlWeb3Wallet/ScreenLoader/Lock/LockPassword/Onboarding/AddOrImportAccount/AddOrImportAccount",
  () => ({
    default: ({
      addAnAccountToWallet,
    }: {
      addAnAccountToWallet: (account: {
        address: string;
        seed: string;
      }) => Promise<void>;
    }) => (
      <button
        onClick={() => {
          addAnAccountToWallet({ address: ACCOUNT, seed: "0xseed" }).catch(
            () => {},
          );
        }}
      >
        add account
      </button>
    ),
  }),
);

import LockManager from "@/scripts/lockManager/lockManager";
import { getStoredValue } from "@/utilities/storageGuards";
import StorageUtil from "@/utilities/storageUtil";
import Onboarding from "./Onboarding";

const ACCOUNT = toChecksumAddress(`Q${"c".repeat(128)}`);
const KEYSTORE = { address: `Q${"c".repeat(128)}`, crypto: {} };
const key = (name: string) => `${V3_STORAGE_PREFIX}${name}`;

const describeSnapshot = (snapshot: Map<string, unknown>) => {
  const accounts: unknown = snapshot.get(key("ACCOUNTS"));
  const listed = getStoredValue(accounts, "ALL_ACCOUNTS");
  const active = getStoredValue(accounts, "ACTIVE_ACCOUNT");
  const rawKeystores = snapshot.get(key("KEYSTORES"));
  const keystores: unknown =
    typeof rawKeystores === "string" ? JSON.parse(rawKeystores) : [];
  return {
    hasAccount: (Array.isArray(listed) && listed.length > 0) || !!active,
    hasKeystore: Array.isArray(keystores) && keystores.length > 0,
  };
};

// The same storage writes qrlStore.setActiveAccount makes.
const setActiveAccount = async (address: string) => {
  await StorageUtil.setActiveAccount(address);
  const accounts = await StorageUtil.getAllAccounts();
  await StorageUtil.setAllAccounts([...new Set([...accounts, address])]);
};

const renderOnboarding = () =>
  render(
    <StoreProvider
      value={mockedStore({
        lockStore: {
          // The route lockStore.encryptAccount takes to the service worker.
          encryptAccount: (account: unknown, password?: string) =>
            LockManager.encryptAccount({
              seed: getStoredValue(account, "seed"),
              password,
            }),
        },
        qrlStore: { setActiveAccount, clearAccountState: () => {} },
        accountLabelsStore: { ensureLabel: async () => {} },
      })}
    >
      <MemoryRouter>
        <Onboarding />
      </MemoryRouter>
    </StoreProvider>,
  );

describe("Onboarding interrupted by a closed browser", () => {
  beforeEach(() => {
    localStore.clear();
    snapshots.length = 0;
    mockEncrypt.mockReset();
  });
  afterEach(cleanup);

  const startSetup = async () => {
    renderOnboarding();
    await userEvent.click(screen.getByText("start setup"));
    await userEvent.click(screen.getByText("set password"));
    await userEvent.click(screen.getByText("add account"));
  };

  it("never stores the account without its encrypted key, or the key without the account", async () => {
    mockEncrypt.mockResolvedValue(KEYSTORE);
    await startSetup();

    await waitFor(() => {
      expect(describeSnapshot(localStore)).toEqual({
        hasAccount: true,
        hasKeystore: true,
      });
    });
    expect(snapshots.length).toBeGreaterThan(0);
    for (const snapshot of snapshots) {
      const { hasAccount, hasKeystore } = describeSnapshot(snapshot);
      expect({ hasAccount, hasKeystore }).toEqual({
        hasAccount: hasKeystore,
        hasKeystore: hasAccount,
      });
    }
  });

  it("leaves a first-run state when the browser closes while the key is being encrypted", async () => {
    // The key derivation never finishes: the browser went away during it.
    mockEncrypt.mockReturnValue(new Promise(() => {}));
    await startSetup();
    await waitFor(() => {
      expect(mockEncrypt).toHaveBeenCalled();
    });

    expect(describeSnapshot(localStore)).toEqual({
      hasAccount: false,
      hasKeystore: false,
    });
    // On the next start the wallet offers setup again, so the user can
    // simply run it once more.
    await expect(LockManager.isLocked()).resolves.toEqual({
      isLocked: true,
      hasPasswordSet: false,
    });
  });

  it("keeps both keys when a second import starts before the first is stored", async () => {
    const other = { address: `Q${"d".repeat(128)}`, crypto: {} };
    const finish: ((keystore: unknown) => void)[] = [];
    mockEncrypt.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push(resolve);
        }),
    );
    const first = LockManager.encryptAccount({ seed: "0x1", password: "pw" });
    const second = LockManager.encryptAccount({ seed: "0x2", password: "pw" });
    await waitFor(() => {
      expect(finish).toHaveLength(2);
    });

    finish[0](KEYSTORE);
    await first;
    finish[1](other);
    await second;

    const stored = await StorageUtil.getKeystores();
    expect(stored.map(({ address }) => address)).toEqual([
      KEYSTORE.address,
      other.address,
    ]);
    await expect(StorageUtil.getAllAccounts()).resolves.toEqual([
      ACCOUNT,
      toChecksumAddress(other.address),
    ]);
  });
});
