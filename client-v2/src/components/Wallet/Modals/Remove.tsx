import { RiAlertFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { DsModalFrame } from "@/widgets/overlays";

import { PgWallet } from "../../../utils";
import { RemovalNotSavedError } from "../../../utils/wallet/removal-not-saved";
import { useBusyPanels } from "../hooks";
import { SaveKeyPanel } from "./SaveKeyPanel";

/**
 * Where the removal stands. While `removing`, the current account is already
 * another one, so no keypair is saved. `unsaved`: the account left the list
 * but comes back on reload; the frame shows why, and only Close is left, as
 * a second Remove would take another account.
 */
type Stage = "asking" | "removing" | "unsaved";

export const Remove = () => {
  const { isBusy, onBusy } = useBusyPanels();
  const [stage, setStage] = useState<Stage>("asking");

  const remove = async () => {
    setStage("removing");
    try {
      await PgWallet.remove();
    } catch (error) {
      setStage(error instanceof RemovalNotSavedError ? "unsaved" : "asking");
      throw error;
    }
  };

  if (stage === "unsaved") {
    return (
      <DsModalFrame
        name="wallet-remove"
        title
        buttonProps={{ text: "Close" }}
      />
    );
  }

  return (
    <DsModalFrame
      name="wallet-remove"
      title
      buttonProps={{
        text: "Remove",
        variant: "destructive",
        onSubmit: remove,
        // Not while the panel saves the key file of the account it removes
        isHeld: isBusy,
      }}
    >
      <div className="flex flex-col">
        <p className="type-body-sm-strong">
          Are you sure you want to remove the current wallet?
        </p>
        <Desc>This action is irreversible!</Desc>
        <Alert.Root className="mt-lg">
          <RiAlertFill aria-hidden />
          <Alert.Description className="type-body-sm">
            You can recover the wallet later if you save the keypair.
          </Alert.Description>
        </Alert.Root>
        {PgWallet.hasKeysInPage() ? (
          <AsyncButton
            type="button"
            variant="tertiary"
            className="mt-lg w-fit"
            disabled={stage === "removing"}
            onClick={() => PgWallet.export()}
            onError={reportButtonFailure("save the keypair")}
          >
            Save keypair
          </AsyncButton>
        ) : (
          <SaveCurrentKey isRemoving={stage === "removing"} onBusy={onBusy} />
        )}
      </div>
    </DsModalFrame>
  );
};

/** Under the `key-origin` provider, the key page's panel saves the current account's file */
const SaveCurrentKey = ({
  isRemoving,
  onBusy,
}: {
  isRemoving: boolean;
  onBusy: (busy: boolean) => void;
}) => {
  const [error, setError] = useState("");
  const current = PgWallet.accounts[PgWallet.currentIndex];
  return (
    (current || isRemoving) && (
      <>
        <SaveKeyPanel
          isFailed={false}
          exported={isRemoving ? undefined : current}
          onError={setError}
          onBusy={onBusy}
          className="mt-lg"
        />
        {error && <Desc>{error}</Desc>}
      </>
    )
  );
};

/** A quiet line under the question, or what the key page said */
const Desc = ({ children }: { children: string }) => (
  <p className="mt-xs type-body-xs text-subtle">{children}</p>
);
