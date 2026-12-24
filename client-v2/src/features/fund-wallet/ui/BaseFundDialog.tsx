import {
  RiAddLine,
  RiAlertFill,
  RiErrorWarningFill,
  RiExternalLinkLine,
  RiSubtractLine,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { Dialog } from "@solana/ui/dialog";
import { Field } from "@solana/ui/field";
import { Link } from "@solana/ui/link";
import type { KeyboardEvent } from "react";
import { useState } from "react";

import { networkInSentence } from "@/constants";
import { AsyncButton } from "@/shared/ds/async-button";
import { ignoreSwipe } from "@/shared/ds/ignore-swipe";
import {
  InputGroup,
  InputGroupButton,
  InputGroupInput,
} from "@/shared/ds/input-group";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { Receiver, SendCheck } from "../model/fund";
import {
  canSend,
  formatSol,
  maxAmount,
  parseAmount,
  stepAmountWith,
} from "../model/fund";
import { NO_EXTENSION } from "../model/no-extension";

/** The amount field's id, which the spec and the tests find it by */
export const AMOUNT_ID = "fund-amount";

/** A wallet the dialog can connect to pay */
export interface FundWalletOption {
  name: string;
  /** Data URI */
  icon: string;
}

/** The connected wallet that pays */
export interface FundPayer {
  name: string;
  /** Data URI */
  icon: string;
  /** Base58 */
  address: string;
  /** In SOL, or where reading it stands */
  balance: number | "loading" | "unavailable";
}

/** What went wrong last, shown above the footer until the next attempt */
export type FundFailure =
  | { kind: "connect-declined"; wallet: string }
  | { kind: "connect-failed"; detail: string }
  | { kind: "send-declined"; wallet: string }
  | { kind: "send-failed"; detail: string }
  /** Sent, possibly landed: sending again could pay twice, so Send stays off */
  | { kind: "send-unconfirmed"; signature: string }
  /** A send from an earlier opening has not settled: Send stays off */
  | { kind: "send-pending" };

export interface BaseFundDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  receiver: Receiver;
  /** Every detected wallet; empty when none is installed */
  wallets: FundWalletOption[];
  /**
   * `undefined` until the user connects a wallet in this dialog; a wallet connected
   * earlier is listed again and must be picked
   */
  payer: FundPayer | undefined;
  /** The Playground's cluster, named beside the amount; `undefined` while unknown */
  cluster: string | undefined;
  amount: string;
  onAmountChange: (amount: string) => void;
  /** Connects the named wallet; the dialog's button waits on it */
  onConnect: (name: string) => Promise<void>;
  /** Sends the amount; the dialog's button waits on it */
  onSend: () => Promise<void>;
  failure: FundFailure | undefined;
  /**
   * The explorer page of an address on the Playground's cluster; `undefined`
   * where the explorer cannot open that cluster, and the address stays text
   */
  addressUrl?: (address: string) => string | undefined;
  /** A phone draws the modal frame's foot: no Cancel, Send across it */
  isPhone?: boolean;
}

const shortAddress = (address: string) =>
  `${address.slice(0, 4)}…${address.slice(-4)}`;

/** A short address, linked to the explorer in a new tab where it can open it */
const AddressLink = ({ address, url }: { address: string; url?: string }) =>
  url ? (
    <Link
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      color="brand"
      className="inline-flex items-center gap-0.5 type-mono-sm no-underline hover:underline"
    >
      {shortAddress(address)}
      <RiExternalLinkLine aria-hidden="true" className="size-icon-xs" />
    </Link>
  ) : (
    <span className="type-mono-sm">{shortAddress(address)}</span>
  );

/** The line under the amount field: a problem, or where the SOL goes */
const amountNoteFor =
  (receiverName: string) =>
  (payer: FundPayer, cluster: string | undefined) =>
  (amount: string): { ok: boolean; error: boolean; text: string } => {
    if (payer.balance === "unavailable") {
      return {
        ok: false,
        error: true,
        text: `Couldn't read ${payer.name}'s balance. Close and open this again to retry.`,
      };
    }
    const check = canSend(
      amount,
      payer.balance === "loading" ? undefined : payer.balance
    );
    if (check.ok) {
      return {
        ok: true,
        error: false,
        text: `Arrives in ${receiverName} on ${
          networkInSentence(cluster) ?? "the Playground's cluster"
        }.`,
      };
    }
    const notes: Record<Exclude<SendCheck, { ok: true }>["problem"], string> = {
      "not-a-number": "Enter an amount above 0.",
      "not-positive": "Enter an amount above 0.",
      "too-precise": "Use at most 9 decimals.",
      checking: "Checking the balance…",
      "above-balance": `${payer.name} holds ${formatSol(
        typeof payer.balance === "number" ? payer.balance : 0
      )}.`,
    };
    return {
      ok: false,
      // Any zero is a hint, not a mistake: the field starts there, and
      // stepping down lands there
      error: check.problem !== "checking" && check.problem !== "not-positive",
      text: notes[check.problem],
    };
  };

/** The shared wallet copy (Spec 12, `wallet`) for a request the user refused */
const declinedIn = (wallet: string) =>
  `You declined in ${wallet}. Nothing was sent.`;

const failureText = (failure: FundFailure) => {
  switch (failure.kind) {
    case "connect-declined":
    case "send-declined":
      return { title: declinedIn(failure.wallet), detail: undefined };
    case "connect-failed":
      return { title: "Could not connect the wallet.", detail: failure.detail };
    case "send-failed":
      return { title: "Could not send.", detail: failure.detail };
    case "send-unconfirmed":
      return {
        title: "Sent, not confirmed yet.",
        detail: `${failure.signature}. Check it in Explorer before you send again.`,
      };
    case "send-pending":
      return {
        title: "An earlier transfer is still waiting.",
        detail: "Answer it in your wallet, or wait until it settles.",
      };
  }
};

const sendLabel = (amount: string) => {
  const parsed = parseAmount(amount);
  return parsed.ok ? `Send ${formatSol(parsed.sol)}` : "Send SOL";
};

/**
 * Moves SOL from the user's own wallet into the Playground account that
 * deploys. Built from design-system parts: no funding design exists yet, so
 * the layout is provisional, and where it opens from is the widget's choice
 * and can move without touching this.
 */
const BaseFundDialog = ({
  open,
  onOpenChange,
  receiver,
  wallets,
  payer,
  cluster,
  amount,
  onAmountChange,
  onConnect,
  onSend,
  failure,
  addressUrl,
  isPhone = false,
}: BaseFundDialogProps) => {
  const [isSending, setIsSending] = useState(false);
  const note = payer
    ? amountNoteFor(receiver.name)(payer, cluster)(amount)
    : undefined;
  const unconfirmed =
    failure?.kind === "send-unconfirmed" || failure?.kind === "send-pending";
  const shown = failure ? failureText(failure) : undefined;
  const max =
    typeof payer?.balance === "number" ? maxAmount(payer.balance) : undefined;
  const lower = stepAmountWith(-1)(amount);
  // Less changes nothing at 0
  const canLower = lower !== amount;

  const handleAmountKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const isModified =
      event.shiftKey || event.altKey || event.metaKey || event.ctrlKey;
    if (isModified) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    onAmountChange(stepAmountWith(event.key === "ArrowUp" ? 1 : -1)(amount));
  };

  // Send keeps its own wait, shown with the button's `loading`: a second
  // press while the wallet asks would start a second transfer
  const handleSend = () => {
    setIsSending(true);
    Promise.resolve()
      .then(onSend)
      .catch(reportButtonFailure("send the SOL"))
      .finally(() => setIsSending(false));
  };

  return (
    <Dialog.Root open={open} onOpenChange={ignoreSwipe(onOpenChange)}>
      <Dialog.Portal>
        <Dialog.Backdrop />
        <Dialog.Popup size="sm">
          <div>
            <Dialog.Header>
              <Dialog.Title>Fund your Playground wallet</Dialog.Title>
              <Dialog.Description>
                Sends SOL from your wallet to{" "}
                <strong className="type-body-sm-strong">{receiver.name}</strong>{" "}
                <AddressLink
                  address={receiver.address}
                  url={addressUrl?.(receiver.address)}
                />
                , the account that deploys.
              </Dialog.Description>
            </Dialog.Header>

            <div className="flex flex-col gap-lg">
              {wallets.length === 0 && (
                <div>
                  <p className="type-body-sm-strong">{NO_EXTENSION.title}</p>
                  <p className="type-body-sm text-subtle">
                    {NO_EXTENSION.hint}
                  </p>
                </div>
              )}

              {wallets.length > 0 && !payer && (
                <div className="flex flex-col gap-xs">
                  {wallets.map((wallet) => (
                    <AsyncButton
                      key={wallet.name}
                      variant="tertiary"
                      className="justify-start"
                      startIcon={
                        <img
                          src={wallet.icon}
                          alt=""
                          className="size-icon-sm"
                        />
                      }
                      loadingText={`Waiting for ${wallet.name}…`}
                      onClick={() => onConnect(wallet.name)}
                      onError={reportButtonFailure(`connect ${wallet.name}`)}
                    >
                      Connect {wallet.name}
                    </AsyncButton>
                  ))}
                </div>
              )}

              {payer && note && (
                <>
                  <p className="flex flex-wrap items-center gap-x-2xs type-body-sm">
                    From
                    <Badge
                      data-slot="badge"
                      icon={
                        <img
                          src={payer.icon}
                          alt=""
                          className="size-icon-xs shrink-0"
                        />
                      }
                    >
                      {payer.name}
                    </Badge>
                    <AddressLink
                      address={payer.address}
                      url={addressUrl?.(payer.address)}
                    />
                    {" · "}
                    {typeof payer.balance === "number"
                      ? formatSol(payer.balance)
                      : "…"}
                  </p>
                  <Field.Root invalid={note.error}>
                    <Field.Label htmlFor={AMOUNT_ID}>Amount (SOL)</Field.Label>
                    <InputGroup>
                      <InputGroupInput
                        id={AMOUNT_ID}
                        inputMode="decimal"
                        autoComplete="off"
                        value={amount}
                        aria-invalid={note.error || undefined}
                        onChange={(event) => onAmountChange(event.target.value)}
                        onKeyDown={handleAmountKey}
                      />
                      <InputGroupButton
                        icon={<RiSubtractLine aria-hidden />}
                        aria-label="Less by 0.1 SOL"
                        disabled={!canLower}
                        onClick={() => onAmountChange(lower)}
                      />
                      <InputGroupButton
                        icon={<RiAddLine aria-hidden />}
                        aria-label="More by 0.1 SOL"
                        onClick={() =>
                          onAmountChange(stepAmountWith(1)(amount))
                        }
                      />
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={max === undefined}
                        onClick={() => max && onAmountChange(max)}
                      >
                        Max
                      </Button>
                    </InputGroup>
                    {note.error ? (
                      <Field.Error match>{note.text}</Field.Error>
                    ) : (
                      <Field.Description>{note.text}</Field.Description>
                    )}
                  </Field.Root>
                </>
              )}

              {payer && cluster === "mainnet" && (
                <Alert.Root tone="warning" role="alert">
                  <RiAlertFill aria-hidden />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Alert.Title>Mainnet uses real SOL</Alert.Title>
                    <Alert.Description>
                      The Playground wallet's key is kept in this browser, where
                      a malicious script could read it. Send only what a deploy
                      needs.
                    </Alert.Description>
                  </div>
                </Alert.Root>
              )}

              {shown && (
                <Alert.Root tone="danger" role="alert">
                  <RiErrorWarningFill aria-hidden />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Alert.Title>{shown.title}</Alert.Title>
                    {shown.detail && (
                      <Alert.Description>{shown.detail}</Alert.Description>
                    )}
                  </div>
                </Alert.Root>
              )}
            </div>
          </div>

          {/* With no payer the foot holds nothing the cross does not do */}
          {payer && (
            <Dialog.Footer layout="end">
              {!isPhone && (
                <Dialog.Close render={<Button variant="secondary" />}>
                  Cancel
                </Dialog.Close>
              )}
              <Button
                variant="primary"
                // On a phone, Send across the foot
                className={isPhone ? "w-full" : undefined}
                // Busy is not unavailable: `loading` keeps its colour
                loading={isSending}
                disabled={!note?.ok || unconfirmed}
                onClick={handleSend}
              >
                {sendLabel(amount)}
              </Button>
            </Dialog.Footer>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default BaseFundDialog;
