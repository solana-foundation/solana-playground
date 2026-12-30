import { Button } from "@solana/ui/button";
import { lazy, Suspense, useEffect, useState } from "react";

import { NETWORKS } from "@/constants";
import type { DeployPath } from "@/entities/deploy-run";
import { payingAccountName } from "@/entities/wallet";
import { isSignInFailure, PgSession, useSignedIn } from "@/features/auth";
import type { GuideFrom } from "@/features/cli-deploy";
import { CliDeployGuide } from "@/features/cli-deploy";
import {
  formatClosingDate,
  formatSol,
  getShownPath,
  isClosingSoonWith,
  PgProgramCloses,
  PgStageDeploy,
  pickDeployPathFor,
  trackClosingWarnedFor,
  useDeployPath,
  useDeployRun,
  useProgramCloses,
  useStageDeploy,
} from "@/features/deploy";
import { fundFor } from "@/features/fund-wallet";
import { IdlBuildGuide } from "@/features/idl-build-guide";
import { ProgramKeypair } from "@/features/program-keypair";
import { createLogger } from "@/shared/lib/logger";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { requestConsole } from "@/widgets/layout-shell";
import { pickNetwork } from "@/widgets/settings-page";
import { useNetworkHold } from "@/widgets/status";

import {
  useBalance,
  useBlockExplorer,
  useProgramInfo,
  useRenderOnChange,
  useWallet,
} from "../../../hooks";
import type { Cluster } from "../../../utils";
import {
  PgConnection,
  PgExplorer,
  PgGlobal,
  PgView,
  PgWallet,
} from "../../../utils";
import type { DeployRecord } from "../state/deploy-history";
import { PgDeployHistory } from "../state/deploy-history";
import type { FlowState } from "../state/stage";
import { PgFlow } from "../state/stage";
import type { DeployDetails, DeployPayer } from "./BaseDeploy";
import BaseDeploy from "./BaseDeploy";
import { deployViewFor } from "./deploy-view";
import IdlActions, {
  loadIdlFile,
  openInteract,
  useIdlName,
} from "./IdlActions";
import { loadKeyPanelWith } from "./lazy-key-panel";
import { markIfToldByStage } from "./stage-failure";

const log = createLogger("flow:deploy");

/** In its own chunk, apart from the deploy stage's */
const KeyPanel = lazy(
  loadKeyPanelWith(() => import("../../../components/Wallet/KeyPanel"))
);

/** This workspace's deployments, newest first */
const readHistory = () =>
  PgDeployHistory.list(PgExplorer.currentWorkspaceName ?? "");

const markDeployFailure = (error: unknown) =>
  markIfToldByStage("deploy", error);

/**
 * Sign in for the faucet, then run the deploy the funding card stopped. A
 * failed sign-in shows on the account row, which `PgSession` updates. The
 * popup can stay open long enough to move elsewhere: a deploy the user no
 * longer looks at would pay for another project or network, so it stops. The
 * run keeps `shown`, the path the card stood on: signing in moves the default.
 */
const signInThenDeployOn = async (shown: DeployPath | undefined) => {
  const cluster = PgConnection.cluster;
  const workspace = PgExplorer.currentWorkspaceName;
  try {
    await PgSession.signInFor("deploy")([]);
  } catch (error) {
    if (isSignInFailure(error)) {
      log.info("sign-in from the deploy stage failed", {
        context: { error: String(error) },
      });
      return;
    }
    reportButtonFailure("sign in")(error);
    return;
  }
  if (
    PgConnection.cluster !== cluster ||
    PgExplorer.currentWorkspaceName !== workspace
  ) {
    log.info("the project or network changed during sign-in, deploy not run");
    return;
  }
  // Signing in from the card is the user's request for SOL
  await PgStageDeploy.startWithAirdrop({ shown, onFailed: markDeployFailure });
};

/**
 * Switches the connection to the offered network of this cluster through
 * Settings' pick, so a running deploy or `anchor idl` write keeps its network
 */
const showNetwork = (cluster: string) => {
  const network = NETWORKS.find((n) => n.cluster === cluster);
  if (network) pickNetwork(network.value);
};

/** The Deploy stage, connected: the flow, the history, the chain, commands */
const Deploy = ({ onChangeNetwork }: { onChangeNetwork: () => void }) => {
  const [flow, setFlow] = useState<FlowState>(PgFlow.state);
  // Read on mount, not only on change: the stage router remounts this stage
  // on every switch, and no event fires to fill it again.
  const [history, setHistory] = useState<DeployRecord[]>(readHistory);
  const [guide, setGuide] = useState<GuideFrom>();
  const stage = useStageDeploy();
  const explorer = useBlockExplorer();
  const programInfo = useProgramInfo();
  const idlName = useIdlName();
  const run = useDeployRun();
  const wallet = useWallet();
  const balance = useBalance();
  const deployState = useRenderOnChange(PgGlobal.onDidChangeDeployState);
  const networkHold = useNetworkHold();
  useRenderOnChange(PgConnection.onDidChangeCluster);
  const deployPath = useDeployPath(useSignedIn() === true);
  const [ownCost, setOwnCost] = useState<string>();

  useEffect(() => {
    const refresh = () => setHistory(readHistory());
    const a = PgFlow.onDidChange(setFlow);
    const b = PgDeployHistory.onDidChange(refresh);
    const c = PgExplorer.onDidSwitchWorkspace(refresh);
    return () => {
      a.dispose();
      b.dispose();
      c.dispose();
    };
  }, []);

  // Only what the chain answered for a deployed program. The authority and
  // the program-data size describe the upgrade path, so they show only while
  // the program can still be upgraded.
  const onChain = programInfo.onChain;
  const deployed = onChain?.deployed === true;
  const upgradable = deployed && onChain?.upgradable === true;
  const details: DeployDetails = {
    upgradable: deployed ? upgradable : undefined,
    authority: upgradable ? onChain?.authority?.toBase58() : undefined,
    programSize: upgradable ? onChain?.programDataLen : undefined,
  };

  const payerFor = (w: NonNullable<typeof wallet>): DeployPayer => {
    const address = w.publicKey.toBase58();
    const paid = typeof balance === "number" ? balance : undefined;
    return w.isPg
      ? {
          address,
          balance: paid,
          playground: true,
          account: payingAccountName(w, PgWallet.accounts.length),
        }
      : { address, balance: paid, playground: false, name: w.name };
  };
  const payer = wallet ? payerFor(wallet) : undefined;

  const saveKeypair = () => {
    try {
      PgWallet.export();
    } catch (error) {
      reportButtonFailure("save the keypair")(error);
      return;
    }
    PgStageDeploy.answerBackup(true);
  };

  // Under the key origin the page holds no key to save: the key page's own
  // button sits in the backup line and saves the file on its click, and only
  // a saved file answers the line. A dialog around it was one more step, and
  // its Done read as the save (user feedback, 26 Nov).
  const account = PgWallet.hasKeysInPage()
    ? undefined
    : PgWallet.accounts[PgWallet.currentIndex];
  const backupSave = account ? (
    <Suspense
      fallback={
        <Button size="sm" variant="raised" disabled>
          Save keypair
        </Button>
      }
    >
      <KeyPanel
        action="export"
        look="callout"
        publicKey={account.publicKey}
        name={account.name}
        onExported={() => PgStageDeploy.answerBackup(true)}
        onError={(message) =>
          PgView.setToast(() => <span>{message}</span>, {
            options: { name: "keypair-save-failed" },
          })
        }
      />
    </Suspense>
  ) : (
    <Button size="sm" variant="raised" onClick={saveKeypair}>
      Save keypair
    </Button>
  );

  // A record's cluster is whatever the browser stored; an explorer that
  // cannot open it gets no link rather than one to mainnet
  const linkWith = (url: (c: Cluster) => string) => (cluster: string) =>
    explorer.opens(cluster as Cluster) ? url(cluster as Cluster) : undefined;

  // A failed build leaves the server's last binary in place, so Deploy stays
  // available when one exists; the stage then asks before using it
  const built =
    flow.build === "done" ||
    (flow.build === "failed" && Boolean(programInfo.uuid));
  const programId = programInfo.pk?.toBase58();
  const closesAt = useProgramCloses(programId);

  // The date is read when the stage opens on the program, and again after a
  // deploy or a call (`PgProgramCloses.init`)
  useEffect(() => {
    void PgProgramCloses.refresh();
  }, [programId]);
  const closesOn =
    closesAt === undefined ? undefined : formatClosingDate(closesAt);
  const closingWarning =
    closesAt !== undefined && isClosingSoonWith(Date.now())(closesAt)
      ? closesOn
      : undefined;
  useEffect(() => {
    if (closingWarning && programId) trackClosingWarnedFor(programId);
  }, [closingWarning, programId]);

  // The cost the "Change" menu quotes: read when it opens, since it asks the
  // build server for the binary
  const handleOpenPathMenu = () => {
    void import("@/commands/deploy/estimate")
      .then(({ estimateDeployCostWithin }) => estimateDeployCostWithin())
      .then((cost) => setOwnCost(cost === null ? undefined : formatSol(cost)))
      .catch((error: unknown) =>
        log.warn("could not read the own-SOL cost", {
          context: { error: String(error) },
        })
      );
  };

  // A deploy typed in the terminal sets `deployState` to "loading" while the
  // stage's phase stays where its last run left it; the view reads both, so
  // either run holds the button (a second press would pause it, a toggle
  // upstream's sidebar offers and Flow does not) and hides the last outcome
  const view = deployViewFor({
    cluster: PgConnection.cluster ?? undefined,
    workspace: PgExplorer.currentWorkspaceName ?? undefined,
    wallet: wallet?.publicKey.toBase58(),
  })({ stage, deployState, flowDeploy: flow.deploy });
  // The funding card is about the user's own SOL, so its buttons keep to that
  // path while the stage shows none
  const shownPath =
    getShownPath(deployPath)?.path ??
    (view.kind === "funding" ? "own_sol" : undefined);

  return (
    <>
      <BaseDeploy
        cluster={PgConnection.cluster}
        built={built}
        networkHold={networkHold}
        view={view}
        details={details}
        history={history}
        payer={payer}
        run={run}
        addressUrl={(id, cluster) =>
          linkWith((c) => explorer.getAddressUrl(id, c))(cluster)
        }
        txUrl={(signature, cluster) =>
          linkWith((c) => explorer.getTxUrl(signature, c))(cluster)
        }
        onDeploy={() =>
          void PgStageDeploy.start({
            shown: shownPath,
            onFailed: markDeployFailure,
          }).catch(reportButtonFailure("deploy"))
        }
        onAirdrop={() =>
          void PgStageDeploy.startWithAirdrop({
            shown: shownPath,
            onFailed: markDeployFailure,
          }).catch(reportButtonFailure("deploy"))
        }
        onSignIn={() =>
          void signInThenDeployOn(shownPath).catch(
            reportButtonFailure("deploy")
          )
        }
        fundFor={fundFor("deploy-card")}
        backupSave={backupSave}
        onDismissBackup={() => PgStageDeploy.answerBackup(false)}
        onStaleBuildAnswer={(answer) => PgStageDeploy.answerStaleBuild(answer)}
        onInteract={() => PgFlow.setStage("interact")}
        onGoToBuild={() => PgFlow.setStage("build")}
        onShowLog={requestConsole}
        onChangeNetwork={onChangeNetwork}
        isNetworkOffered={(cluster) =>
          NETWORKS.some((n) => n.cluster === cluster)
        }
        onShowNetwork={showNetwork}
        idlUpload={<IdlActions mode="upload-button" />}
        idlGuide={
          <IdlBuildGuide
            surface="deploy"
            onLoadIdl={loadIdlFile}
            onInteract={openInteract}
          />
        }
        idlName={idlName}
        // Keyed on the project: an open dialog or a note never carries over
        // to another project's keypair
        programKeypair={
          <ProgramKeypair key={PgExplorer.currentWorkspaceName ?? ""} />
        }
        onOpenCliGuide={setGuide}
        deployPath={deployPath}
        ownCost={ownCost}
        onPickPath={(path, redeploy) =>
          pickDeployPathFor(PgExplorer.currentWorkspaceName ?? "")(
            path,
            redeploy
          )
        }
        onOpenPathMenu={handleOpenPathMenu}
        closesOn={closesOn}
        closingWarning={closingWarning}
      />
      <CliDeployGuide
        from={guide}
        onClose={() => setGuide(undefined)}
        cluster={PgConnection.cluster ?? undefined}
        built={built}
        programId={programId}
      />
    </>
  );
};

export default Deploy;
