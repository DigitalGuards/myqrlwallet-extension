import { useStore } from "@/stores/store";
import { Web3BaseWalletAccount } from "@theqrl/web3";
import { observer } from "mobx-react-lite";
import { useEffect, useState } from "react";
import AddOrImportAccount from "./AddOrImportAccount/AddOrImportAccount";
import LockPasswordSetup from "./LockPasswordSetup/LockPasswordSetup";
import OnboardingCompleted from "./OnboardingCompleted/OnboardingCompleted";
import Welcome from "./Welcome/Welcome";

export const ONBOARDING_STEPS = Object.freeze({
  WELCOME: "WELCOME",
  SET_PASSWORD: "SET_PASSWORD",
  ADD_OR_IMPORT_ACCOUNT: "ADD_OR_IMPORT_ACCOUNT",
  COMPLETED: "COMPLETED",
});

export type OnboardingStepType =
  (typeof ONBOARDING_STEPS)[keyof typeof ONBOARDING_STEPS];

const Onboarding = observer(() => {
  const { lockStore, qrlStore, accountLabelsStore } = useStore();

  const [step, setStep] = useState<OnboardingStepType>(
    ONBOARDING_STEPS.WELCOME,
  );
  const [password, setPassword] = useState("");

  // Onboarding only runs when the wallet has no accounts, so anything this
  // document still holds in memory belongs to a wallet that was just reset
  // (the stores are per-document singletons, and a reset performed in
  // another surface never touches this one). Without this, the destroyed
  // wallet's address renders here and its "continue with this account"
  // path stays reachable.
  useEffect(() => {
    qrlStore.clearAccountState();
  }, []);

  const selectStep = (step: OnboardingStepType) => {
    setStep(step);
  };

  const setNewPassword = (password: string) => {
    setPassword(password);
  };

  const addAnAccountToWallet = async (account: Web3BaseWalletAccount) => {
    // The service worker stores the keystore, the account entry and the
    // active-account pointer in one write, so a browser closed at any
    // point leaves either a wallet that unlocks or a first-run state. The
    // pointer is set here only after that, which also keeps the "account
    // ready" card (and with it Done) away until the key is on disk.
    await lockStore.encryptAccount(account, password);
    await qrlStore.setActiveAccount(account.address);
    // Name it now so the header reads "Account N" immediately.
    // Never let a naming failure strand onboarding after the keystore is
    // already persisted: syncLabels backstops the label later.
    await accountLabelsStore.ensureLabel(account.address).catch(() => {});
  };

  if (step === ONBOARDING_STEPS.WELCOME)
    return <Welcome selectStep={selectStep} />;

  if (step === ONBOARDING_STEPS.SET_PASSWORD)
    return (
      <LockPasswordSetup
        selectStep={selectStep}
        setNewPassword={setNewPassword}
      />
    );

  if (step === ONBOARDING_STEPS.ADD_OR_IMPORT_ACCOUNT)
    return (
      <AddOrImportAccount
        selectStep={selectStep}
        addAnAccountToWallet={addAnAccountToWallet}
      />
    );

  return <OnboardingCompleted />;
});

export default Onboarding;
