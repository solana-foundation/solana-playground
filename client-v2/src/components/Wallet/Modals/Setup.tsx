import { RiAlertFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { type ReactNode, useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { createLogger } from "@/shared/lib/logger";
import { isPlainRefusal } from "@/shared/lib/plain-refusal";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { DsModalFrame } from "@/widgets/overlays";

import { PgWallet, PgWeb3 } from "../../../utils";
import { KeypairFileError } from "../../../utils/wallet/keypair-file";
import { useBusyPanels, useDraftKey } from "../hooks";
import { addExistingImportedKey, addNewImportedKey } from "../imported-key";
import { importedText } from "../imported-text";
import { KeyPanel } from "../KeyPanel";
import { SaveKeyPanel } from "./SaveKeyPanel";

const log = createLogger("wallet:setup");

/** The Setup dialog for the wallet's provider: keys in the page, or on the key origin */
export const Setup = () =>
  PgWallet.hasKeysInPage() ? <LocalSetup /> : <KeyOriginSetup />;

/** Under the `local` provider: the keypair is made and saved in the page */
const LocalSetup = () => {
  const [text, setText] = useState("");
  const [keypair] = useState(PgWeb3.Keypair.generate);

  const handleSetup = () => {
    if (!PgWallet.accounts.length) PgWallet.add({ keypair });
    return true; // Indicate the setup has been completed successfully
  };

  const handleExport = () => {
    if (!PgWallet.accounts.length) {
      PgWallet.export({
        name: PgWallet.getNextAvailableAccountName(),
        keypair,
      });
    } else {
      PgWallet.export();
    }
  };

  const handleImport = async () => {
    setText("");
    try {
      // Never removes the wallet the user already has: the file may be
      // cancelled or not a keypair. `PgWallet.add` switches to an account
      // that is already there.
      const imported = await PgWallet.import();
      if (imported) {
        const { name } = PgWallet.accounts[PgWallet.currentIndex];
        setText(
          importedText(
            {
              publicKey: imported.keypair.publicKey.toBase58(),
              added: imported.added,
            },
            name
          )
        );
      }
    } catch (err) {
      // A bad file, or accounts held by a running deploy: not a failure
      if (err instanceof KeypairFileError || isPlainRefusal(err)) {
        setText(err.message);
        return;
      }
      log.error(err, { report: true });
      setText(importFailure(err));
    }
  };

  return (
    <SetupBody onSubmit={handleSetup} text={text}>
      <AsyncButton
        type="button"
        variant="tertiary"
        onClick={handleExport}
        onError={reportButtonFailure("save the keypair")}
      >
        Save keypair
      </AsyncButton>
      <AsyncButton
        type="button"
        variant="tertiary"
        onClick={handleImport}
        onError={reportButtonFailure("import the keypair")}
      >
        Import keypair
      </AsyncButton>
    </SetupBody>
  );
};

/**
 * Under the `key-origin` provider: the key is made in the key page when the
 * dialog opens, and its file is saved, or another imported, by the key page's
 * own panels; the page never holds the key
 */
const KeyOriginSetup = () => {
  const [text, setText] = useState("");
  const draft = useDraftKey();
  const { isBusy, onBusy, whenIdle } = useBusyPanels();

  const handleSetup = async () => {
    if (!PgWallet.accounts.length) {
      const made = await draft.made();
      // An import may have started while the key was made: closing now would
      // drop its panel's port, so wait for it, and keep its account if it
      // landed instead of adding the made key beside it
      await whenIdle();
      if (!PgWallet.accounts.length) PgWallet.add({ publicKey: made });
    }
    return true; // Indicate the setup has been completed successfully
  };

  const handleImported = (publicKey: string, isNew: boolean) => {
    try {
      setText(
        isNew ? addNewImportedKey(publicKey) : addExistingImportedKey(publicKey)
      );
    } catch (err) {
      // Accounts held by a running deploy: say so, it is not a failure
      if (isPlainRefusal(err)) {
        setText(err.message);
        return;
      }
      log.error(err, { report: true });
      setText(importFailure(err));
    }
  };

  return (
    <SetupBody onSubmit={handleSetup} text={text} isHeld={isBusy}>
      <SaveKeyPanel
        isFailed={draft.isFailed}
        exported={exportedFor(draft.publicKey)}
        onError={setText}
        onBusy={onBusy}
      />
      <KeyPanel
        action="import"
        onImported={handleImported}
        onError={setText}
        onBusy={onBusy}
      />
    </SetupBody>
  );
};

/**
 * @param made the key the dialog made, once made
 * @returns the account whose file Setup saves: before the first account, the
 * key the dialog made; after an import, the current account, as the local
 * Setup saves
 */
const exportedFor = (made: string | undefined) => {
  const current = PgWallet.accounts[PgWallet.currentIndex];
  if (PgWallet.accounts.length && current) {
    return { publicKey: current.publicKey, name: current.name };
  }
  if (!made) return undefined;
  return { publicKey: made, name: PgWallet.getNextAvailableAccountName() };
};

const importFailure = (err: unknown) =>
  "Could not import the keypair: " +
  (err instanceof Error ? err.message : String(err));

/** What both Setups show: the explanation, the key file's buttons, the result */
const SetupBody = ({
  onSubmit,
  text,
  isHeld = false,
  children,
}: {
  onSubmit: () => boolean | Promise<boolean>;
  text: string;
  /** Continue and Cancel wait, as while a key panel is busy */
  isHeld?: boolean;
  children: ReactNode;
}) => (
  <DsModalFrame
    name="wallet-setup"
    title="Playground Wallet"
    buttonProps={{
      text: "Continue",
      onSubmit,
      isHeld,
    }}
  >
    <section>
      <h3 className="mb-1 type-body-sm-strong">What is it?</h3>
      <p className="text-subtle">
        Playground wallet is a native wallet that speeds up development by
        auto-approving transactions.
      </p>
    </section>
    <section className="mt-lg">
      <h3 className="mb-1 type-body-sm-strong">How to setup?</h3>
      <p className="text-subtle">
        You don't need to do anything other than saving the keypair for future
        use. You can also choose to import an existing wallet.
      </p>
      <Alert.Root tone="warning" role="alert" className="mt-lg">
        <RiAlertFill aria-hidden />
        <Alert.Description className="type-body-sm">
          Wallet information is stored in your browser. You are going to lose
          the wallet if you clear this site's data unless you save the keypair.
        </Alert.Description>
      </Alert.Root>
      <div className="mt-lg flex gap-2xs">{children}</div>
      {text && <p className="mt-lg type-body-xs text-subtle">{text}</p>}
    </section>
  </DsModalFrame>
);
