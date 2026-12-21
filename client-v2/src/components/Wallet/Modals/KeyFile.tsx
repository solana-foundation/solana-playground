import { type ReactNode, useState } from "react";

import { createLogger } from "@/shared/lib/logger";
import { isPlainRefusal } from "@/shared/lib/plain-refusal";
import { DsModalFrame, useModalId } from "@/widgets/overlays";

import { PgView, PgWallet } from "../../../utils";
import { useBusyPanels } from "../hooks";
import { addExistingImportedKey, addNewImportedKey } from "../imported-key";
import { KeyPanel } from "../KeyPanel";

const log = createLogger("wallet:key-file");

/**
 * Settings' Import under the `key-origin` provider: the key page's panel reads
 * the file and is the dialog's one action. An import closes the dialog and a
 * toast says what it did; a failure stays in the dialog. A Done beside the
 * panel only closed it, and read as the action (user feedback, 26 Nov).
 */
export const ImportKey = () => {
  const id = useModalId();
  const [text, setText] = useState("");
  const { onBusy } = useBusyPanels();
  const handleImported = (publicKey: string, isNew: boolean) => {
    try {
      const imported = isNew
        ? addNewImportedKey(publicKey)
        : addExistingImportedKey(publicKey);
      PgView.closeModal(undefined, id);
      PgView.setToast(() => <span>{imported}</span>, {
        options: { name: "wallet-imported" },
      });
    } catch (err) {
      // Accounts held by a running deploy: say so, it is not a failure
      if (isPlainRefusal(err)) {
        setText(err.message);
        return;
      }
      log.error(err, { report: true });
      setText(
        "Could not import the keypair: " +
          (err instanceof Error ? err.message : String(err))
      );
    }
  };
  return (
    <DsModalFrame name="wallet-import" title="Import keypair">
      <div className="flex flex-col">
        <Desc isFirst>
          Pick a .json file saved from Playground or the Solana CLI.
        </Desc>
        <KeyPanel
          action="import"
          look="primary"
          onImported={handleImported}
          onError={setText}
          onBusy={onBusy}
          className="mt-lg self-end"
        />
        {text && <Desc>{text}</Desc>}
      </div>
    </DsModalFrame>
  );
};

/**
 * Settings' Export under the `key-origin` provider: the key page's panel saves
 * the current account's file and is the dialog's one action; a save closes
 * the dialog
 */
export const ExportKey = () => {
  const id = useModalId();
  const [text, setText] = useState("");
  const { onBusy } = useBusyPanels();
  const current = PgWallet.accounts[PgWallet.currentIndex];
  return (
    <DsModalFrame name="wallet-export" title="Export keypair">
      <div className="flex flex-col">
        <Desc isFirst>
          Save {current?.name ?? "the wallet"}'s keypair to recover the wallet
          later.
        </Desc>
        {current && (
          <KeyPanel
            action="export"
            look="primary"
            publicKey={current.publicKey}
            name={current.name}
            onError={setText}
            onExported={() => PgView.closeModal(undefined, id)}
            onBusy={onBusy}
            className="mt-lg self-end"
          />
        )}
        {text && <Desc>{text}</Desc>}
      </div>
    </DsModalFrame>
  );
};

/** A quiet line: what to do, or what the key page said */
const Desc = ({
  isFirst = false,
  children,
}: {
  /** The dialog's first line, with no room above it */
  isFirst?: boolean;
  children: ReactNode;
}) => (
  <p className={`type-body-xs text-subtle ${isFirst ? "" : "mt-xs"}`}>
    {children}
  </p>
);
