import { mockedStore } from "@/__mocks__/mockedStore";
import { StoreProvider } from "@/stores/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import Onboarding from "./Onboarding";

vi.mock(
  "@/components/QrlWeb3Wallet/ScreenLoader/Lock/LockPassword/Onboarding/Welcome/Welcome",
  () => ({
    default: ({ selectStep }: { selectStep: (step: string) => void }) => (
      <div>
        Mocked Welcome
        <button
          onClick={() => {
            selectStep("ADD_OR_IMPORT_ACCOUNT");
          }}
        >
          skip to accounts
        </button>
      </div>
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
          addAnAccountToWallet({ address: "QNew", seed: "0xseed" }).catch(
            () => {},
          );
        }}
      >
        add account
      </button>
    ),
  }),
);
vi.mock(
  "@/components/QrlWeb3Wallet/ScreenLoader/Lock/LockPassword/Onboarding/LockPasswordSetup/LockPasswordSetup",
  () => ({ default: () => <div>Mocked Lock Password Setup</div> }),
);

describe("Onboarding", () => {
  afterEach(cleanup);

  const renderComponent = (mockedStoreValues = mockedStore()) =>
    render(
      <StoreProvider value={mockedStoreValues}>
        <MemoryRouter>
          <Onboarding />
        </MemoryRouter>
      </StoreProvider>,
    );

  it("should render the welcome screen as the first step", () => {
    renderComponent(
      mockedStore({
        lockStore: { encryptAccount: async () => {} },
        qrlStore: {
          setActiveAccount: async (_accountAddress: string) => {},
        },
      }),
    );

    expect(screen.getByText("Mocked Welcome")).toBeInTheDocument();
  });

  it("points the active account only after the keystore write", async () => {
    const calls: string[] = [];
    const encryptAccount = vi.fn(() => {
      calls.push("encrypt");
      return Promise.resolve();
    });
    const setActiveAccount = vi.fn(() => {
      calls.push("activate");
      return Promise.resolve();
    });
    renderComponent(
      mockedStore({
        lockStore: { encryptAccount },
        qrlStore: { setActiveAccount, clearAccountState: () => {} },
        accountLabelsStore: { ensureLabel: async () => {} },
      }),
    );

    await userEvent.click(screen.getByText("skip to accounts"));
    await userEvent.click(screen.getByText("add account"));

    await waitFor(() => {
      expect(setActiveAccount).toHaveBeenCalledWith("QNew");
    });
    expect(calls).toEqual(["encrypt", "activate"]);
  });

  it("leaves the account pointer alone when the keystore write fails", async () => {
    const setActiveAccount = vi.fn(async () => {});
    const encryptAccount = vi.fn(() =>
      Promise.reject(new Error("service worker unreachable")),
    );
    renderComponent(
      mockedStore({
        lockStore: { encryptAccount },
        qrlStore: { setActiveAccount, clearAccountState: () => {} },
      }),
    );

    await userEvent.click(screen.getByText("skip to accounts"));
    await userEvent.click(screen.getByText("add account"));

    await waitFor(() => {
      expect(encryptAccount).toHaveBeenCalled();
    });
    expect(setActiveAccount).not.toHaveBeenCalled();
  });
});
