import type { RemixiconComponentType } from "@remixicon/react";
import {
  RiAddLine,
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiDropFill,
  RiDropLine,
  RiFileCopyLine,
  RiFolderDownloadFill,
  RiFolderDownloadLine,
  RiFolderUploadFill,
  RiFolderUploadLine,
  RiMoreFill,
  RiMoreLine,
  RiPencilFill,
  RiPencilLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";
import type { FC, ReactNode } from "react";
import { useRef } from "react";

import { faucetLink } from "@/shared/lib/faucet";
import { createLogger } from "@/shared/lib/logger";
import {
  markFailureShown,
  reportButtonFailure,
} from "@/shared/lib/report-button-failure";

import { NO_FAUCET } from "../../commands/airdrop/no-faucet";
import {
  isAirdropClosed,
  isAirdropRefused,
  isNetworkUnreachable,
  refusalOf,
} from "../../commands/airdrop/report";
import { toggleWallet } from "../../commands/connect/connect-wallet";
import { isSignInFailure } from "../../features/auth";
import { FaucetRefusedToast } from "../../features/fund-wallet";
import { useCopy, useRenderOnChange } from "../../hooks";
import { NETWORK_UNREACHABLE } from "../../shared/lib/faucet-limit";
import type { Fn } from "../../utils";
import { PgConnection, PgView, PgWallet } from "../../utils";
import { AccountsHeldError } from "../../utils/wallet/accounts-held";
import { KeypairFileError } from "../../utils/wallet/keypair-file";
import Img from "../Img";
import { useAirdrop, useDarken } from "./hooks";
import { importedText } from "./imported-text";

const log = createLogger("wallet:settings");

const MoreIcon = icon(RiMoreLine, RiMoreFill);
const AirdropIcon = icon(RiDropLine, RiDropFill);
const EditIcon = icon(RiPencilLine, RiPencilFill);
const DeleteIcon = icon(RiDeleteBinLine, RiDeleteBinFill);
const ImportIcon = icon(RiFolderDownloadLine, RiFolderDownloadFill);
const ExportIcon = icon(RiFolderUploadLine, RiFolderUploadFill);

/** A row of the menu: its icon, or a wallet's image, then its words */
const Item = ({
  icon: ItemIcon,
  image,
  destructive = false,
  disabled,
  onClick,
  children,
}: {
  icon?: RemixiconComponentType | ReturnType<typeof icon>;
  /** A wallet's image, in the icon's place */
  image?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) => (
  <Menu.Item
    disabled={disabled}
    className={destructive ? "text-danger" : undefined}
    onClick={onClick}
  >
    {ItemIcon ? <ItemIcon aria-hidden /> : image}
    {children}
  </Menu.Item>
);

// The menu ignores the promise an `onClick` returns, so a rejection (a dialog
// chunk that failed to load) would be unhandled and the click would seem to do
// nothing. Log it for the team and tell the user.
const openModal = async (action: string, load: () => Promise<unknown>) => {
  try {
    await load();
  } catch (err) {
    log.error(err, { report: true, context: { action } });
    PgView.setToast(
      () => <span>Could not open that. Reload and try again.</span>,
      { options: { name: "menu-action-failed" } }
    );
  }
};

// The toast says what the import did (`importedText`). A file that is not a
// keypair is the user's to fix, so the toast says why; anything else is a
// failed click. A closed picker resolves with nothing and says nothing.
const importWallet = async () => {
  try {
    const imported = await PgWallet.import();
    if (!imported) return;

    const { name } = PgWallet.accounts[PgWallet.currentIndex];
    const text = importedText(
      {
        publicKey: imported.keypair.publicKey.toBase58(),
        added: imported.added,
      },
      name
    );
    PgView.setToast(() => <span>{text}</span>, {
      options: { name: "wallet-imported" },
    });
  } catch (err) {
    // A file that is not a keypair, or accounts a running deploy holds
    if (err instanceof KeypairFileError || err instanceof AccountsHeldError) {
      const { message } = err;
      const toast =
        err instanceof AccountsHeldError
          ? "wallet-accounts-held"
          : "wallet-import-not-keypair";
      PgView.setToast(() => <span>{message}</span>, {
        options: { name: toast },
      });
      return;
    }
    reportButtonFailure("import the wallet")(err);
  }
};

interface SettingsProps {
  showRename: Fn;
}

const Settings: FC<React.PropsWithChildren<SettingsProps>> = ({
  showRename,
}) => {
  const { airdrop, faucet } = useAirdrop("wallet");
  const { darken, lighten } = useDarken();
  // Add, Remove and Import are disabled while a deploy holds the accounts
  useRenderOnChange(PgWallet.onDidChangeSwitchHeld);

  const wallet = PgWallet.current!;
  const isPg = wallet.isPg;
  const [, copyAddress] = useCopy(wallet.publicKey.toBase58());

  // Choosing Rename mounts the rename input. The menu would return focus to
  // the trigger on close, so typing would go nowhere, and the input is
  // focused instead once the menu has let go. Every other item keeps the
  // menu's return.
  const choseRename = useRef(false);
  const rename = () => {
    choseRename.current = true;
    showRename();
  };

  return (
    <div className="absolute start-3 flex">
      <Menu.Root
        onOpenChange={(open) => {
          if (open) {
            choseRename.current = false;
            darken();
          } else {
            lighten();
          }
        }}
      >
        <Menu.Trigger
          render={
            <Button
              variant="ghost"
              size="xs"
              icon={<MoreIcon aria-hidden />}
              aria-label="More"
              title="More"
            />
          }
        />
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup
              // Wide enough for "Disconnect <wallet> Wallet" on one line
              className="min-w-56"
              finalFocus={() => {
                if (!choseRename.current) return true;
                return (
                  document.getElementById(PgView.ids.WALLET_RENAME_INPUT) ??
                  true
                );
              }}
            >
              <Item icon={RiFileCopyLine} onClick={copyAddress}>
                Copy address
              </Item>
              {faucet === "available" && (
                <Item
                  icon={AirdropIcon}
                  onClick={() => {
                    // What the request is for, taken now: a network switched while
                    // it waits must not move the refusal's faucet link there
                    const asked = {
                      walletAddress: wallet.publicKey.toBase58(),
                      amount: PgConnection.getAirdropAmount() ?? undefined,
                      cluster: PgConnection.cluster ?? undefined,
                    };
                    airdrop().then(
                      // Said here too: under Home no terminal shows what it printed
                      () =>
                        PgView.setToast(() => <span>Airdrop received.</span>, {
                          options: { name: "airdrop-received" },
                        }),
                      (error: unknown) => {
                        // Any refusal gets the way round, not "Could not airdrop"
                        if (isAirdropRefused(error)) {
                          const refusal = refusalOf(error);
                          markFailureShown(error);
                          // Logged, not toasted twice; the limit is expected
                          if (refusal === "other" && !isAirdropClosed(error)) {
                            reportButtonFailure("airdrop")(error);
                          }
                          PgView.setToast(FaucetRefusedToast, {
                            componentProps: {
                              refusal,
                              address: asked.walletAddress,
                              href: faucetLink(asked),
                            },
                            options: {
                              name: "airdrop-refused",
                              duration: 15000,
                            },
                          });
                          return;
                        }
                        // No faucet answered: the web faucet is no way round
                        if (isNetworkUnreachable(error)) {
                          markFailureShown(error);
                          PgView.setToast(
                            () => <span>{NETWORK_UNREACHABLE}</span>,
                            {
                              options: { name: "airdrop-unreachable" },
                            }
                          );
                          return;
                        }
                        // A cancelled, blocked or refused sign-in is held in
                        // `PgSession.signInState`, and the account row shows it
                        if (isSignInFailure(error)) markFailureShown(error);
                        reportButtonFailure("airdrop")(error);
                      }
                    );
                  }}
                >
                  Airdrop
                </Item>
              )}
              {faucet === "none" && (
                <Item icon={AirdropIcon} disabled>
                  {NO_FAUCET}
                </Item>
              )}
              <Item
                icon={RiAddLine}
                disabled={PgWallet.isSwitchHeld}
                onClick={() =>
                  openModal("add", async () => {
                    const { Add } = await import("./Modals/Add");
                    await PgView.setModal(Add);
                  })
                }
              >
                Add
              </Item>
              {isPg && (
                <Item icon={EditIcon} onClick={rename}>
                  Rename
                </Item>
              )}
              {isPg && (
                <Item
                  icon={DeleteIcon}
                  disabled={PgWallet.isSwitchHeld}
                  destructive
                  onClick={() =>
                    openModal("remove", async () => {
                      const { Remove } = await import("./Modals/Remove");
                      await PgView.setModal(Remove);
                    })
                  }
                >
                  Remove
                </Item>
              )}
              <Item
                icon={ImportIcon}
                disabled={PgWallet.isSwitchHeld}
                onClick={
                  PgWallet.hasKeysInPage()
                    ? importWallet
                    : () =>
                        openModal("import", async () => {
                          const { ImportKey } = await import(
                            "./Modals/KeyFile"
                          );
                          await PgView.setModal(ImportKey);
                        })
                }
              >
                Import
              </Item>
              {isPg && (
                <Item
                  icon={ExportIcon}
                  onClick={
                    PgWallet.hasKeysInPage()
                      ? () => PgWallet.export()
                      : () =>
                          openModal("export", async () => {
                            const { ExportKey } = await import(
                              "./Modals/KeyFile"
                            );
                            await PgView.setModal(ExportKey);
                          })
                  }
                >
                  Export
                </Item>
              )}
              {PgWallet.standardWallets.map((standardWallet) => (
                <Item
                  key={standardWallet.name}
                  destructive={standardWallet.connected}
                  image={
                    // An image, which the item does not size as it does its icons
                    <Img
                      src={standardWallet.icon}
                      alt={standardWallet.name}
                      className="size-icon-sm shrink-0 rounded-xs"
                    />
                  }
                  onClick={() => {
                    toggleWallet(standardWallet.name.toLowerCase()).catch(
                      reportButtonFailure(
                        standardWallet.connected
                          ? `disconnect from ${standardWallet.name}`
                          : `connect ${standardWallet.name}`
                      )
                    );
                  }}
                >
                  {standardWallet.connected
                    ? `Disconnect ${walletOf(standardWallet.name)}`
                    : `Connect ${walletOf(standardWallet.name)}`}
                </Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
};

/** A wallet's name as the menu says it: "Phantom Wallet", "Coinbase Wallet" */
const walletOf = (name: string) =>
  /\bwallet$/i.test(name) ? name : `${name} Wallet`;

export default Settings;
