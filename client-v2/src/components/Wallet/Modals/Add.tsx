import { RiInformationFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { type ReactNode, useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { ValidatedField } from "@/shared/ds/validated-input";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { DsModalFrame } from "@/widgets/overlays";

import { PgWallet, PgWeb3 } from "../../../utils";
import { useBusyPanels, useDraftKey } from "../hooks";
import { SaveKeyPanel } from "./SaveKeyPanel";

/** The Add dialog for the wallet's provider: keys in the page, or on the key origin */
export const Add = () =>
  PgWallet.hasKeysInPage() ? <LocalAdd /> : <KeyOriginAdd />;

/** Under the `local` provider: the keypair is made and saved in the page */
const LocalAdd = () => {
  const [keypair] = useState(PgWeb3.Keypair.generate);
  return (
    <AddBody onSubmit={(name) => PgWallet.add({ name, keypair })}>
      {(name) => (
        <AsyncButton
          type="button"
          variant="tertiary"
          className="mt-xs w-fit"
          onClick={() => PgWallet.export({ name, keypair })}
          onError={reportButtonFailure("save the keypair")}
        >
          Save keypair
        </AsyncButton>
      )}
    </AddBody>
  );
};

/**
 * Under the `key-origin` provider: the key is made in the key page when the
 * dialog opens and its file saved by the key page's panel; closing without
 * creating drops it (`useDraftKey`). Closing after Create asks the same
 * forget, which does nothing once an account holds the key.
 */
const KeyOriginAdd = () => {
  const draft = useDraftKey();
  const [error, setError] = useState("");
  const { isBusy, onBusy } = useBusyPanels();
  return (
    <AddBody
      onSubmit={async (name) =>
        PgWallet.add({ name, publicKey: await draft.made() })
      }
      isHeld={isBusy}
    >
      {(name) => (
        <>
          <SaveKeyPanel
            isFailed={draft.isFailed}
            exported={
              draft.publicKey ? { publicKey: draft.publicKey, name } : undefined
            }
            onError={setError}
            onBusy={onBusy}
            className="mt-xs"
          />
          {error && <Desc>{error}</Desc>}
        </>
      )}
    </AddBody>
  );
};

/** What both Adds show: the name, the callout, and the key file's button */
const AddBody = ({
  onSubmit,
  isHeld = false,
  children,
}: {
  onSubmit: (name: string) => unknown;
  /** Create and Cancel wait, as while a key panel is busy */
  isHeld?: boolean;
  children: (name: string) => ReactNode;
}) => {
  const [name, setName] = useState(() => {
    // Passing `PgWallet.getNextAvailableAccountName` directly to the `useState`
    // makes the name incorrect (n+1 name)
    return PgWallet.getNextAvailableAccountName();
  });
  const [error, setError] = useState("");

  return (
    <DsModalFrame
      name="wallet-add"
      title
      buttonProps={{
        text: "Create",
        onSubmit: () => onSubmit(name),
        disabled: !!error,
        isHeld,
      }}
    >
      <div className="flex flex-col">
        <p className="type-body-sm-strong">
          Are you sure you want to create a new wallet?
        </p>
        <Desc>This will create a brand new keypair.</Desc>

        <ValidatedField
          label="Account name"
          className="mt-md"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          validator={PgWallet.validateAccountName}
          error={error}
          setError={setError}
        />

        <Alert.Root tone="info" className="mt-lg">
          <RiInformationFill aria-hidden />
          <Alert.Description className="type-body-sm">
            Saving the keypair will allow you to recover the wallet.
          </Alert.Description>
        </Alert.Root>
        {children(name)}
      </div>
    </DsModalFrame>
  );
};

/** A quiet line under the question, or what the key page said */
const Desc = ({ children }: { children: string }) => (
  <p className="mt-xs type-body-xs text-subtle">{children}</p>
);
