import { FrownIcon } from "lucide-react";
import type { FC } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import styled, { css } from "styled-components";

import { createLogger } from "@/shared/lib/logger";
import { Button } from "@/shared/ui/button";
import { Callout, CalloutDescription } from "@/shared/ui/callout";
import { Icon } from "@/shared/ui/icon";

import { useBlockExplorer, useConnection } from "../../hooks";
import type { PgWeb3 } from "../../utils";
import { PgCommon, PgConnection, PgTheme, PgWallet } from "../../utils";
import Link from "../Link";
import { SpinnerWithBg } from "../Loading";
import { describeTxsError } from "./txs-error";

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
    <TxsWrapper>
      <TxsTitleWrapper>
        <TxsTitleText>Transactions</TxsTitleText>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Refresh"
          onClick={refresh}
          className="mr-2"
        >
          <Icon name="refresh" />
        </Button>
      </TxsTitleWrapper>

      <TxsTable>
        <TxsTableHeader>
          <Signature>Signature</Signature>
          <Slot>Slot</Slot>
          <Time>
            Time
            <Icon name="time" size={16} />
          </Time>
        </TxsTableHeader>

        <SpinnerWithBg loading={loading}>
          {signatures?.length ? (
            signatures.map((info, i) => <Tx key={i} {...info} />)
          ) : (
            <NoTransaction>
              {!loading &&
                (error ? (
                  <Callout variant="error">
                    <FrownIcon />
                    <CalloutDescription>{error}</CalloutDescription>
                  </Callout>
                ) : (
                  <Callout>
                    <FrownIcon />
                    <CalloutDescription>
                      No transaction found.
                    </CalloutDescription>
                  </Callout>
                ))}
            </NoTransaction>
          )}
        </SpinnerWithBg>
      </TxsTable>
    </TxsWrapper>
  );
};

const TxsWrapper = styled.div`
  ${({ theme }) => css`
    ${PgTheme.convertToCSS(theme.components.wallet.main.transactions.default)};
  `}
`;

const TxsTitleWrapper = styled.div`
  ${({ theme }) => css`
    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.title.default
    )};
  `}
`;

const TxsTitleText = styled.span`
  ${({ theme }) => css`
    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.title.text
    )};
  `}
`;

const TxsTable = styled.div`
  ${({ theme }) => css`
    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.table.default
    )};
  `}
`;

const TxsTableHeader = styled.div`
  ${({ theme }) => css`
    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.table.header
    )};
  `}
`;

const NoTransaction = styled.div`
  padding: 2rem;
  display: flex;
  align-items: center;
  justify-content: center;
  color: ${({ theme }) => theme.colors.default.textSecondary};

  & > svg {
    margin-right: 0.5rem;
    width: 1.5rem;
    height: 1.5rem;
  }
`;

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
    <TxWrapper ref={wrapperRef} onMouseEnter={enter} onMouseLeave={leave}>
      {hover ? (
        <HoverWrapper>
          <Link href={blockExplorer.getTxUrl(signature)}>
            {blockExplorer.name}
          </Link>
        </HoverWrapper>
      ) : (
        <>
          <Signature>
            {err && <Icon name="error" size={16} className="text-error" />}
            {signature.substring(0, 5)}...
          </Signature>
          <Slot>{slot}</Slot>
          {timePassed && <Time>{timePassed}</Time>}
        </>
      )}
    </TxWrapper>
  );
};

const TxWrapper = styled.div`
  ${({ theme }) => css`
    &:not(:last-child) {
      border-bottom: 1px solid ${theme.colors.default.border};
    }

    & > div {
      height: 1rem;
    }

    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.table.row.default
    )};
  `}
`;

const HoverWrapper = styled.div`
  display: flex;
  justify-content: space-around;
  width: 100%;
`;

const Signature = styled.div`
  ${({ theme }) => css`
    & > svg {
      margin-right: 0.25rem;
    }

    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.table.row.signature
    )};
  `}
`;

const Slot = styled.div`
  ${({ theme }) => css`
    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.table.row.slot
    )};
  `}
`;

const Time = styled.div`
  ${({ theme }) => css`
    & > svg {
      margin-left: 0.25rem;
    }

    ${PgTheme.convertToCSS(
      theme.components.wallet.main.transactions.table.row.time
    )};
  `}
`;

export default Transactions;
