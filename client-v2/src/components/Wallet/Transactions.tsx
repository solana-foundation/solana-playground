import {
  RiCloseCircleFill,
  RiCloseCircleLine,
  RiEmotionUnhappyFill,
  RiEmotionUnhappyLine,
  RiExternalLinkLine,
  RiRefreshLine,
  RiTimeFill,
  RiTimeLine,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Link } from "@solana/ui/link";
import { Spinner } from "@solana/ui/spinner";
import type { FC } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import { createLogger } from "@/shared/lib/logger";

import { useBlockExplorer, useConnection } from "../../hooks";
import { PgCommon, PgConnection, PgWallet, PgWeb3 } from "../../utils";
import { describeTxsError } from "./txs-error";

const FrownIcon = icon(RiEmotionUnhappyLine, RiEmotionUnhappyFill);
const ErrorIcon = icon(RiCloseCircleLine, RiCloseCircleFill);
const TimeIcon = icon(RiTimeLine, RiTimeFill);

/** The columns' widths, shared by the heading row and the rows under it */
const SIGNATURE = "flex w-[40%] items-center gap-1";
const SLOT = "w-[40%]";
const TIME = "flex w-[20%] items-center justify-end gap-1";

const log = createLogger("wallet:transactions");

const Transactions = () => {
  const [signatures, setSignatures] =
    useState<PgWeb3.ConfirmedSignatureInfo[]>();
  const [refreshCount, setRefreshCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const connection = useConnection();

  useEffect(() => {
    // A request still out when the connection or the wallet changes must not
    // overwrite the list the next one draws
    let stale = false;
    const { dispose } = PgWallet.onDidChangeCurrent(async (wallet) => {
      // The wallet passes through `null` while it switches; the list is
      // closing or about to be redrawn
      if (!wallet) return;
      setLoading(true);
      try {
        const _signatures = await PgCommon.transition(
          connection.getSignaturesForAddress(wallet.publicKey, { limit: 10 })
        );
        if (stale) return;

        setSignatures(_signatures);
        setError("");
      } catch (e: unknown) {
        if (stale) return;
        // `stale` is set when the connection changes, so the current cluster
        // is the one that failed
        const cluster = PgConnection.cluster;

        // The list says what failed; the endpoint's own words go to the log.
        // Not reported: an endpoint that is down or limits requests is the
        // user's network, and the list asks again every 30 s
        log.warn("could not read the wallet's transactions", {
          context: { cluster, error: String(e) },
        });
        setError(
          describeTxsError(e, { endpoint: connection.rpcEndpoint, cluster })
        );
        setSignatures([]);
      } finally {
        if (!stale) setLoading(false);
      }
    });

    return () => {
      stale = true;
      dispose();
    };
  }, [connection, refreshCount]);

  const refresh = useCallback(() => {
    setRefreshCount((c) => c + 1);
  }, []);

  // Refresh transactions every 30s
  useEffect(() => {
    const intervalId = setInterval(() => {
      refresh();
    }, 30000);

    return () => clearInterval(intervalId);
  }, [refresh]);

  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="type-body-sm-strong">Transactions</span>
        <Button
          variant="ghost"
          size="sm"
          icon={<RiRefreshLine aria-hidden />}
          aria-label="Refresh"
          title="Refresh"
          trim="end"
          onClick={refresh}
        />
      </div>

      <div className="mt-xs overflow-hidden rounded-card border border-default bg-sunken">
        <div className="flex border-b border-separator px-lg py-xs type-body-xs-strong text-subtle">
          <div className={SIGNATURE}>Signature</div>
          <div className={SLOT}>Slot</div>
          <div className={TIME}>
            Time
            <TimeIcon aria-hidden className="size-icon-sm" />
          </div>
        </div>

        {/* The list under a veil and a spinner while it loads */}
        <div className="relative">
          {loading && (
            <div className="absolute inset-0 z-1 grid place-items-center bg-scrim">
              <Spinner />
            </div>
          )}
          {signatures?.length ? (
            signatures.map((info, i) => <Tx key={i} {...info} />)
          ) : (
            <div className="flex items-center justify-center p-3xl text-subtle">
              {!loading &&
                (error ? (
                  <Alert.Root tone="danger" role="alert">
                    <FrownIcon aria-hidden />
                    <Alert.Description className="type-body-sm">
                      {error}
                    </Alert.Description>
                  </Alert.Root>
                ) : (
                  <Alert.Root>
                    <FrownIcon aria-hidden />
                    <Alert.Description className="type-body-sm">
                      No transaction found.
                    </Alert.Description>
                  </Alert.Root>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const Tx: FC<React.PropsWithChildren<PgWeb3.ConfirmedSignatureInfo>> = ({
  signature,
  slot,
  err,
  blockTime,
}) => {
  const [hover, setHover] = useState(false);

  const enter = useCallback(() => setHover(true), []);
  const leave = useCallback(() => setHover(false), []);

  const wrapperRef = useRef<HTMLDivElement>(null);

  // There is an issue where moving the mouse over the elements fast makes the
  // `hover` state inconsistent i.e. `hover === true` when the pointer is not on
  // the element. This `useEffect` fixes the mentioned inconsistency.
  //
  // https://github.com/facebook/react/issues/4492
  useEffect(() => {
    if (!hover) return;

    const id = setTimeout(
      () => setHover(wrapperRef.current?.matches(":hover") === true),
      10
    );
    return () => clearTimeout(id);
  }, [hover]);

  const now = new Date().getTime() / 1000;
  const timePassed = blockTime
    ? PgCommon.formatSeconds(now - blockTime, { shorten: true })
    : null;

  const blockExplorer = useBlockExplorer();

  return (
    <div
      ref={wrapperRef}
      onMouseEnter={enter}
      onMouseLeave={leave}
      className="flex px-lg py-xs type-body-xs text-subtle not-last:border-b not-last:border-separator hover:bg-emphasized-hover hover:text-strong [&>div]:h-4"
    >
      {hover ? (
        <div className="flex w-full justify-around">
          <Link
            href={blockExplorer.getTxUrl(signature)}
            target="_blank"
            rel="noopener noreferrer"
            color="brand"
            className="inline-flex items-center gap-1 no-underline hover:underline"
          >
            {blockExplorer.name}
            <RiExternalLinkLine aria-hidden className="size-icon-sm" />
          </Link>
        </div>
      ) : (
        <>
          <div className={SIGNATURE}>
            {err && (
              <ErrorIcon aria-hidden className="size-icon-sm text-danger" />
            )}
            {signature.substring(0, 5)}...
          </div>
          <div className={SLOT}>{slot}</div>
          {timePassed && <div className={TIME}>{timePassed}</div>}
        </>
      )}
    </div>
  );
};

export default Transactions;
