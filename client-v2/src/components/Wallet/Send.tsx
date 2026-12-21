import { Collapsible } from "@solana/ui/collapsible";
import { useEffect, useRef, useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { ValidatedField } from "@/shared/ds/validated-input";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { useBalance, useKeybind } from "../../hooks";
import { PgCommon, PgTerminal, PgTx, PgWallet, PgWeb3 } from "../../utils";

const Send = () => (
  // A card: its header reads as something to press, with the chevron at the
  // end of the row, and the form opens inside it
  <Collapsible.Root className="mb-lg overflow-hidden rounded-card bg-emphasized">
    <Collapsible.Trigger className="w-full justify-between rounded-none px-lg py-md text-strong not-data-disabled:not-data-panel-open:hover:bg-emphasized-hover">
      Send
    </Collapsible.Trigger>
    <Collapsible.Panel>
      <SendExpanded />
    </Collapsible.Panel>
  </Collapsible.Root>
);

const SendExpanded = () => {
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [disabled, setDisabled] = useState(true);

  const balance = useBalance();

  // Send button disable
  useEffect(() => {
    setDisabled(
      !(
        PgCommon.isPk(recipient) &&
        PgCommon.isFloat(amount) &&
        balance &&
        balance > parseFloat(amount)
      )
    );
  }, [recipient, amount, balance]);

  const send = async () => {
    if (disabled) return;

    await PgTerminal.process(async () => {
      PgTerminal.println(
        PgTerminal.info(`Sending ${amount} SOL to ${recipient}...`)
      );

      const wallet = PgWallet.current;
      if (!wallet) throw new Error("Wallet not connected");

      const ix = PgWeb3.SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: new PgWeb3.PublicKey(recipient),
        lamports: PgWeb3.solToLamports(parseFloat(amount)),
      });
      const txHash = await PgTx.send(ix);
      const txResult = await PgCommon.transition(PgTx.confirm(txHash));
      if (txResult?.err) {
        throw new Error(`Transfer failed: ${JSON.stringify(txResult.err)}`, {
          cause: txResult.err,
        });
      }

      PgTerminal.println(PgTerminal.success("Success."));

      // Reset inputs
      setRecipient("");
      setAmount("");
    });
  };

  const recipientInputRef = useRef<HTMLInputElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  useKeybind("Enter", {
    handle: () => {
      // Only send if one of the inputs is in focus
      switch (document.activeElement) {
        case recipientInputRef.current:
        case amountInputRef.current:
          // The button's `onError` does not see a send started by a key
          return send().catch(reportButtonFailure("send SOL"));
      }
      return undefined;
    },
    // Make `Enter` usable elsewhere (e.g. editor new line)
    opts: { noPreventDefault: true },
  });

  return (
    <div className="flex flex-col gap-md px-lg pt-xs pb-lg">
      {/* The two fields sit closer to each other than to the button */}
      <div className="flex flex-col gap-xs">
        <ValidatedField
          ref={recipientInputRef}
          value={recipient}
          onChange={(ev) => setRecipient(ev.target.value)}
          validator={PgCommon.isPk}
          placeholder="Recipient address"
        />
        <ValidatedField
          ref={amountInputRef}
          value={amount}
          onChange={(ev) => setAmount(ev.target.value)}
          validator={(input) => {
            if (
              !PgCommon.isFloat(input) ||
              (balance && parseFloat(input) > balance)
            ) {
              throw new Error("Invalid amount");
            }
          }}
          placeholder="SOL amount"
        />
      </div>
      <AsyncButton
        onClick={send}
        onError={reportButtonFailure("send SOL")}
        disabled={disabled}
        loadingText="Sending..."
        variant="secondary"
        className="w-full"
      >
        Send
      </AsyncButton>
    </div>
  );
};

export default Send;
