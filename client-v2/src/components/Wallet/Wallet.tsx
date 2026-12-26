import {
  RiArrowDownSLine,
  RiCloseLine,
  RiQuestionFill,
  RiQuestionLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";
import { Popover } from "@solana/ui/popover";
import { Tooltip } from "@solana/ui/tooltip";
import type { FC } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Rnd } from "react-rnd";
import styled, { css } from "styled-components";

import { ValidatedField } from "@/shared/ds/validated-input";

import {
  useKeybind,
  useOnClickOutside,
  useRenderOnChange,
  useWallet,
} from "../../hooks";
import type { Fn, Wallet as WalletType } from "../../utils";
import { PgCommon, PgView, PgWallet } from "../../utils";
import ErrorBoundary from "../ErrorBoundary";
import FadeIn from "../FadeIn";
import Img from "../Img";
import { forgetWalletAnchor, onWalletAnchor, walletAnchor } from "./anchor";
import Balance from "./Balance";
import { useDarken } from "./hooks";
import Send from "./Send";
import Settings from "./Settings";
import Transactions from "./Transactions";

const QuestionIcon = icon(RiQuestionLine, RiQuestionFill);

const Wallet = () => {
  const show = useRenderOnChange(PgWallet.onDidChangeShow);

  const wallet = useWallet();

  if (!show || !wallet) return null;

  return <FloatingWallet />;
};

/** Space between the wallet chip and the window opened above it */
const ANCHOR_GAP = 8;

const FloatingWallet = () => {
  const rnd = useRef<Rnd>(null);
  // The window stays where it opened until the user drags it, or until the
  // chip asks again, which brings it back above the chip
  const [anchor, setAnchor] = useState(walletAnchor);
  const isDragged = useRef(false);
  useEffect(() => {
    const stop = onWalletAnchor((next) => {
      isDragged.current = false;
      setAnchor(next);
    });
    return () => {
      stop();
      forgetWalletAnchor();
      // A drag cut short by closing the window must not leave the page unselectable
      document.body.style.userSelect = "";
    };
  }, []);

  const tabHeight = document
    .getElementById(PgView.ids.TABS)
    ?.getBoundingClientRect().height;
  const top = tabHeight ?? 32;

  // Opened from the chip, the window sits right above it, right edges
  // aligned like the chip's popover (Almaz, 25 Nov). Its height is known only
  // once it renders and grows as the balance and transactions load, so its
  // bottom stays pinned above the chip until the user drags it.
  useLayoutEffect(() => {
    const el = rnd.current?.getSelfElement();
    if (!anchor || !el) return;
    const place = () => {
      if (isDragged.current) return;
      rnd.current?.updatePosition({
        x: Math.max(12, anchor.right - WALLET_WIDTH),
        y: Math.max(top, anchor.top - el.offsetHeight - ANCHOR_GAP),
      });
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor, top]);

  return (
    <>
      <WalletBound id={WALLET_BOUND_ID} />
      <Rnd
        ref={rnd}
        onDragStart={() => {
          isDragged.current = true;
          // Dragging over the page behind would select its text. Only while
          // the drag lasts, so the page's own selection is untouched after it
          document.body.style.userSelect = "none";
        }}
        onDragStop={() => {
          document.body.style.userSelect = "";
        }}
        default={{
          x: window.innerWidth - (WALLET_WIDTH + 12),
          y: top,
          width: "fit-content",
          height: "fit-content",
        }}
        minWidth={WALLET_WIDTH}
        maxWidth={WALLET_WIDTH}
        enableResizing={false}
        bounds={"#" + WALLET_BOUND_ID}
        enableUserSelectHack={false}
        // Above the page (the program cards' buttons are `z-10`), under the
        // full pages (`z-40`) and the dialogs and menus (`z-50`)
        style={{ zIndex: 30 }}
      >
        {/* A design-system area: the window and everything in it. Two
            backgrounds: `elevated` is a faint tint of white, so it needs the
            page colour under it to be opaque, or the page shows through */}
        <FadeIn
          data-ds
          className={[
            "size-full rounded-card bg-page shadow-elevation-3",
            "bg-[linear-gradient(var(--surface-elevated),var(--surface-elevated))]",
          ].join(" ")}
        >
          <ErrorBoundary>
            <WalletTop />
            <WalletMain />
          </ErrorBoundary>
        </FadeIn>
      </Rnd>
    </>
  );
};

const WALLET_WIDTH = 320;

const WALLET_BOUND_ID = "wallet-bound";

const WalletBound = styled.div`
  ${({ theme }) => css`
    position: absolute;
    margin: ${theme.views.sidebar.right.title.height} 0.75rem
      ${theme.views.bottom.height} ${theme.views.sidebar.left.default.width};
    width: calc(100% - (0.75rem + ${theme.views.sidebar.left.default.width}));
    height: calc(
      100% -
        (
          ${theme.views.sidebar.right.title.height} +
            ${theme.views.bottom.height}
        )
    );
    z-index: -1;
  `}
`;

const WalletTop = () => {
  const [rename, setRename] = useState(false);

  const showRename = useCallback(() => setRename(true), []);
  const hideRename = useCallback(() => setRename(false), []);

  return (
    <div className="relative flex h-12 items-center justify-center px-3">
      <Settings showRename={showRename} />
      {rename ? <WalletRename hideRename={hideRename} /> : <WalletName />}
      <WalletClose />
    </div>
  );
};

export const WalletName = () => {
  const wallet = useWallet();
  // The account items are disabled while a deploy holds the accounts
  useRenderOnChange(PgWallet.onDidChangeSwitchHeld);
  const { darken, lighten } = useDarken();

  const getAccountDisplayName = useCallback((account: WalletType) => {
    const name = PgCommon.withMaxLength(account.name, 12);

    // On standard wallet disconnect, the `publicKey` field appears `null` for a
    // brief moment until `PgWallet.getConnectedStandardWallets` runs again.
    //
    // TODO: Make sure `publicKey` can never be `null`
    if (!account.publicKey) return name;
    return `${name} - (${PgCommon.shorten(account.publicKey.toBase58())})`;
  }, []);

  if (!wallet) return null;

  return (
    <span className="inline-flex items-center gap-2xs">
      <Menu.Root onOpenChange={(open) => (open ? darken() : lighten())}>
        {/* One button carries both triggers: the tooltip's renders the
          menu's, which renders the button */}
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <Menu.Trigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    startIcon={
                      wallet.isPg ? undefined : (
                        <Img
                          src={wallet.icon}
                          alt={wallet.name}
                          className="size-icon-sm shrink-0"
                        />
                      )
                    }
                    endIcon={<RiArrowDownSLine aria-hidden />}
                    className="text-subtle hover:text-strong data-popup-open:text-strong"
                  />
                }
              />
            }
          >
            {getAccountDisplayName(wallet)}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner>
              <Tooltip.Popup>Accounts</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup>
              {/* All of the Playground Wallet accounts */}
              {PgWallet.accounts.map((acc, i) => (
                <Menu.Item
                  key={"pg-" + i}
                  // A running deploy holds the accounts (`PgWallet.holdSwitch`)
                  disabled={PgWallet.isSwitchHeld}
                  onClick={() => PgWallet.switch(i)}
                >
                  {getAccountDisplayName(PgWallet.create(acc))}
                </Menu.Item>
              ))}
              {/* All of the connected Wallet Standard accounts */}
              {PgWallet.getConnectedStandardWallets().map((standardWallet) => (
                <Menu.Item
                  key={"standard-" + standardWallet.name}
                  disabled={PgWallet.isSwitchHeld}
                  onClick={() => PgWallet.selectStandard(standardWallet.name)}
                >
                  {/* An image, which the item does not size as it does its icons */}
                  <Img
                    src={standardWallet.icon}
                    alt={standardWallet.name}
                    className="size-icon-sm shrink-0 rounded-xs"
                  />
                  {getAccountDisplayName(standardWallet)}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {/* Beside the trigger, not in it: a button inside a button. Only a
          Playground wallet is kept here and signs without asking. A popover,
          not a tooltip: it opens on tap too, and screen readers get it */}
      {wallet.isPg && (
        <Popover.Root>
          <Popover.Trigger
            openOnHover
            render={
              <Button
                variant="ghost"
                size="xs"
                icon={<QuestionIcon aria-hidden />}
                aria-label="About the Playground wallet"
                className="text-subtle hover:text-strong"
              />
            }
          />
          <Popover.Portal>
            <Popover.Positioner>
              <Popover.Popup className="max-w-64">
                <Popover.Description className="type-body-sm text-pretty">
                  {PG_WALLET_HELP}
                </Popover.Description>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    </span>
  );
};

/** Spec 12's "Wallet panel help" */
const PG_WALLET_HELP =
  "A wallet kept in this browser. Playground uses it to deploy and to sign your calls without asking. Use it for devnet, testnet and local clusters only.";

interface WalletRenameProps {
  hideRename: Fn;
}

const WalletRename: FC<React.PropsWithChildren<WalletRenameProps>> = ({
  hideRename,
}) => {
  const [name, setName] = useState(PgWallet.current!.name);

  const inputRef = useRef<HTMLInputElement>(null);

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.select();
  }, []);

  // Close on outside clicks
  useOnClickOutside(inputRef, hideRename);

  // Keybinds
  useKeybind([
    {
      keybind: "Enter",
      handle: () => {
        PgWallet.rename(name);
        hideRename();
      },
    },
    {
      keybind: "Escape",
      handle: hideRename,
    },
  ]);

  return (
    <ValidatedField
      ref={inputRef}
      id={PgView.ids.WALLET_RENAME_INPUT}
      size="sm"
      value={name}
      onChange={(ev) => setName(ev.target.value)}
      validator={PgWallet.validateAccountName}
      placeholder="Rename wallet..."
    />
  );
};

const WalletClose = () => (
  <Button
    variant="ghost"
    size="xs"
    icon={<RiCloseLine aria-hidden />}
    aria-label="Close"
    onClick={() => (PgWallet.show = false)}
    title="Close"
    className="absolute end-3"
  />
);

/**
 * Darkened while one of the window's menus is open (`useDarken` adds the
 * class); the top-down tint is the old theme's brand glow
 */
const WalletMain = () => (
  <div
    id={PgView.ids.WALLET_MAIN}
    className={[
      "relative cursor-auto rounded-card p-lg",
      "bg-[linear-gradient(0deg,var(--surface-elevated)_75%,var(--surface-brand-subtle)_100%)]",
      "after:pointer-events-none after:absolute after:inset-0 after:rounded-card after:transition-colors after:content-['']",
      // `PgView.classNames.DARKEN`, spelled out so Tailwind finds the class
      "[&.darken]:after:bg-scrim",
    ].join(" ")}
  >
    <Balance />
    <Send />
    <Transactions />
  </div>
);

export default Wallet;
