import { RiAlertFill, RiErrorWarningFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { Select } from "@solana/ui/select";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { createPortal } from "react-dom";

import { UNKNOWN_NETWORK } from "@/constants";
import { AsyncButton } from "@/shared/ds/async-button";
import { CopyButton } from "@/shared/ds/copy-button";
import {
  StageEmpty,
  StageEmptyActions,
  StageEmptyDescription,
  StageEmptyEyebrow,
  StageEmptyNotice,
  StageEmptyTitle,
} from "@/shared/ds/stage-empty";
import { StatusDot } from "@/shared/ds/status-dot";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { Stage } from "../state/stage";
import { clusterTitle } from "./cluster-title";
import { shortenId } from "./interact-callouts";
import type { InteractSurface } from "./interact-surface";
import {
  STAGE_ACTION,
  STAGE_BODY,
  STAGE_FOOT,
  STAGE_FRAME,
} from "./stage-layout";

/** One deployment in the toolbar's picker */
export interface DeploymentOption {
  id: string;
  label: string;
}

export interface BaseInteractProps {
  /** The toolbar's mono meta line, e.g. "latest · devnet · 6PNd..." */
  meta: string;
  deployments: DeploymentOption[];
  selected: string | null;
  onPick: (id: string) => void;
  surface: InteractSurface;
  /** The cluster's name for the program chip; undefined until the endpoint has been read */
  cluster: string | undefined;
  /** The cluster as a sentence names it ("devnet"); undefined until the endpoint has been read */
  network: string | undefined;
  onGoTo: (stage: Extract<Stage, "build" | "deploy">) => void;
  /** The "Upload IDL" action (`IdlActions mode="upload"`) */
  idlLoad: ReactNode;
  /** "Build the IDL locally", beside Upload IDL */
  idlGuide: ReactNode;
  /**
   * Why an Anchor IDL of spec 0.1.0 (Anchor 0.30 on) cannot be called
   * (`readIdl`'s reason), shown on the `bad-idl` surface; absent for any
   * other IDL
   */
  idlRefusal?: string;
  /** The form, drawn only on the `ready` surface */
  form: ReactNode;
  /** The program the calls go to; absent when there is none to name */
  programId: string | undefined;
  /** The code was built after the last deploy on this network */
  builtAfterDeploy: boolean;
  /** The fee payer cannot pay one fee; `airdrop` is absent without a faucet */
  solNeeded:
    | {
        balance: number;
        cluster: string;
        airdrop: (() => Promise<void>) | undefined;
      }
    | undefined;
}

type EmptySurface = Exclude<InteractSurface, "ready">;

/** What an empty surface says; `notice` is an error, shown as a callout */
interface EmptyCopy {
  title: string;
  description?: (network: string) => string;
  notice?: string;
}

/**
 * Spec 03's "Interact with nothing to call" (Spec 08's EMPTY-04). Before a
 * build and before a deploy Interact asks for the same step, a deploy, so the
 * two surfaces share it.
 */
const NOTHING_TO_CALL: EmptyCopy = {
  title: "Nothing to call yet",
  description: () => "Deploy the program, and its instructions show up here.",
};

const COPY: Record<EmptySurface, EmptyCopy> = {
  "no-project": {
    title: "No project open",
    description: () => "Open a project or start a new one to call its program.",
  },
  // Interact's own missing piece is a deployment, as the prototype says it;
  // Deploy then asks for the build
  "not-built": NOTHING_TO_CALL,
  "no-idl": {
    title: "This program has no IDL",
    description: () =>
      "The Playground's build does not produce an IDL. Build the IDL on your machine, then upload it to call the program's instructions.",
  },
  "no-program-id": {
    title: "No program id",
    description: () =>
      "The program has no public key. Building the program creates one.",
  },
  checking: {
    title: "Checking the program",
    description: (network) =>
      `Reading the program from ${network} to see whether it is deployed.`,
  },
  "bad-idl": {
    title: "This IDL can't be read",
    notice:
      "You've imported a corrupted IDL. Please double check you've imported an Anchor IDL.",
  },
  unreachable: {
    title: "Can't reach the network",
    notice:
      "Connection error. Please try changing the RPC endpoint from the settings.",
  },
  "not-deployed": NOTHING_TO_CALL,
};

/**
 * Before a deploy, Upload IDL sits in the stage's foot beside Go to Deploy,
 * as it sits beside Deploy's pill, rather than in the toolbar: it is the
 * other way to something to call, a program deployed elsewhere
 */
const isNothingToCall = (surface: InteractSurface) =>
  surface === "not-built" || surface === "not-deployed";

/** Where Upload IDL and the guide sit: one answer per surface, so the guide's one portal slot is drawn exactly once */
const idlPlacement = (surface: InteractSurface): "header" | "body" =>
  surface === "no-idl" || isNothingToCall(surface) ? "body" : "header";

/** The step that supplies what an empty surface lacks, if there is one */
const action = (p: BaseInteractProps, surface: EmptySurface): ReactNode => {
  if (surface === "no-program-id") {
    return (
      <Button
        data-slot="brand-button"
        variant="primary"
        size={STAGE_ACTION}
        onClick={() => p.onGoTo("build")}
      >
        Go to Build
      </Button>
    );
  }
  if (idlPlacement(surface) === "header") return undefined;
  if (isNothingToCall(surface)) {
    return (
      <>
        <Button
          data-slot="brand-button"
          variant="primary"
          size={STAGE_ACTION}
          onClick={() => p.onGoTo("deploy")}
        >
          Go to Deploy
        </Button>
        {/* Outlines after the pill, so the pill keeps the focus, as Deploy's
            Upload IDL. From md up the row wraps: in a narrow stage (at
            1024 px, say, beside the navigation, the assistant and the files)
            Upload IDL, the IDL's name and "Build the IDL locally" are wider
            than the stage, and a centred row that cannot wrap cuts both ends
            off. On a phone the two stack, each as wide as the screen */}
        <div className="flex justify-center gap-2xs md:flex-wrap md:items-center max-md:w-full max-md:flex-col max-md:items-stretch max-md:[&>*]:w-full max-md:[&>*>*]:w-full max-md:[&_button]:w-full">
          {p.idlLoad}
          {p.idlGuide}
        </div>
      </>
    );
  }
  return (
    <>
      {p.idlLoad}
      {p.idlGuide}
    </>
  );
};

const Empty = ({
  p,
  surface,
}: {
  p: BaseInteractProps;
  surface: EmptySurface;
}) => {
  const copy = COPY[surface];
  const act = action(p, surface);
  const notice =
    surface === "bad-idl" && p.idlRefusal
      ? `This IDL uses ${p.idlRefusal}, which Interact cannot call yet.`
      : copy.notice;
  return (
    <StageEmpty className={STAGE_BODY}>
      {isNothingToCall(surface) && p.cluster && (
        // The network nothing is deployed on, as Deploy's stage names it
        <StageEmptyEyebrow>
          <StatusDot />
          {clusterTitle(p.cluster)}
        </StageEmptyEyebrow>
      )}
      <StageEmptyTitle>{copy.title}</StageEmptyTitle>
      {copy.description && (
        <StageEmptyDescription>
          {copy.description(p.network ?? UNKNOWN_NETWORK)}
        </StageEmptyDescription>
      )}
      {notice && (
        <StageEmptyNotice>
          <Alert.Root
            role="alert"
            data-slot="callout"
            tone="danger"
            className="text-start"
          >
            <RiErrorWarningFill aria-hidden />
            <Alert.Description className="type-body-sm">
              {notice}
            </Alert.Description>
          </Alert.Root>
        </StageEmptyNotice>
      )}
      {act && (
        <StageEmptyActions className={STAGE_FOOT}>{act}</StageEmptyActions>
      )}
    </StageEmpty>
  );
};

/** What stands between the person and a useful call, above the form */
const Callouts = ({ p }: { p: BaseInteractProps }) => {
  // eslint-disable-next-line unicorn/no-null -- a React component renders nothing with null
  if (!p.builtAfterDeploy && !p.solNeeded) return null;
  return (
    <div className="flex max-w-[42rem] flex-col gap-md px-2xl pt-2xl">
      {p.builtAfterDeploy && (
        <Alert.Root role="alert" data-slot="callout" tone="warning">
          <RiAlertFill aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Alert.Description className="type-body-sm">
              The deployed program is older than your code. Redeploy to call the
              latest version.
            </Alert.Description>
            <div className="mt-xs flex flex-wrap gap-2xs">
              <Button
                size="sm"
                variant="raised"
                onClick={() => p.onGoTo("deploy")}
              >
                Redeploy
              </Button>
            </div>
          </div>
        </Alert.Root>
      )}
      {p.solNeeded && (
        <Alert.Root role="alert" data-slot="callout" tone="warning">
          <RiAlertFill aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Alert.Description className="type-body-sm">
              {`This call needs a small fee in ${p.solNeeded.cluster} SOL. Your wallet has ${p.solNeeded.balance} SOL.`}
            </Alert.Description>
            {p.solNeeded.airdrop && (
              <div className="mt-xs flex flex-wrap gap-2xs">
                <AsyncButton
                  variant="raised"
                  size="sm"
                  onClick={p.solNeeded.airdrop}
                  onError={reportButtonFailure(
                    `get ${p.solNeeded.cluster} SOL`
                  )}
                >
                  Get {p.solNeeded.cluster} SOL
                </AsyncButton>
              </div>
            )}
          </div>
        </Alert.Root>
      )}
    </div>
  );
};

/** The program the stage calls, shortened, with copy, and its network */
const Program = ({
  id,
  cluster,
}: {
  id: string;
  cluster: string | undefined;
}) => (
  <div className="flex flex-wrap items-center gap-xs type-body-xs text-subtle">
    <span>Program</span>
    <code className="type-mono-xs text-strong" title={id}>
      {shortenId(id)}
    </code>
    <CopyButton
      value={id}
      label="Copy program id"
      onError={reportButtonFailure("copy the program id")}
    />
    {cluster && (
      <>
        <span aria-hidden="true">·</span>
        <span>{cluster}</span>
      </>
    )}
  </div>
);

/**
 * The Interact stage drawn from props: the toolbar, then the form or why
 * there is none. The toolbar is the prototype's: the title row with the
 * program under it, then the deployment picker and the upload on a row of
 * their own. On a phone the tab above already says Interact, so the head is
 * that one row, the picker at the start and the upload at the end.
 */
const BaseInteract = (props: BaseInteractProps) => {
  // One portal node moves between slots, so the guide's own upload turning the surface ready does not remount it and close its dialog
  const [guideNode] = useState(() => {
    const el = document.createElement("div");
    el.className = "contents";
    return el;
  });
  const slot = useCallback(
    (el: HTMLDivElement | null) => {
      el?.append(guideNode);
    },
    [guideNode]
  );
  const p: BaseInteractProps = {
    ...props,
    idlGuide: <div ref={slot} className="contents" />,
  };
  return (
    <>
      {createPortal(props.idlGuide, guideNode)}
      <StageView p={p} />
    </>
  );
};

const StageView = ({ p }: { p: BaseInteractProps }) => (
  <div data-ds className="flex h-full flex-col">
    <div className="flex flex-col items-start gap-lg border-b border-separator px-2xl py-md max-md:min-h-15 max-md:justify-center max-md:py-xs max-md:ps-xl max-md:pe-xs">
      <div className="flex flex-col gap-1 max-md:hidden">
        <div className="flex flex-wrap items-baseline gap-sm">
          <h2 className="m-0 type-heading-xl text-strong">Interact</h2>
          <span className="type-mono-sm text-subtle">{p.meta}</span>
        </div>
        {p.surface === "ready" && p.programId && (
          <Program id={p.programId} cluster={p.cluster} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-lg max-md:w-full max-md:flex-nowrap max-md:justify-between max-md:gap-xs">
        <DeploymentPicker p={p} />
        {idlPlacement(p.surface) === "header" && (
          <>
            {p.idlLoad}
            {p.idlGuide}
          </>
        )}
      </div>
    </div>
    <div className={STAGE_FRAME}>
      {p.surface === "ready" ? (
        <>
          <Callouts p={p} />
          {p.form}
        </>
      ) : (
        <Empty p={p} surface={p.surface} />
      )}
    </div>
  </div>
);

/**
 * The toolbar's deployment picker, the DS `Select`: its label beside it, the
 * ids in the mono face. With no deployment it is off and says "None yet".
 */
const DeploymentPicker = ({ p }: { p: BaseInteractProps }) => {
  const items = p.deployments.map((d) => ({ value: d.id, label: d.label }));
  return (
    <Select.Root
      items={items}
      // eslint-disable-next-line unicorn/no-null -- Base UI's Select holds no value at `null`
      value={p.selected ?? null}
      onValueChange={(value) => {
        if (typeof value === "string") p.onPick(value);
      }}
      disabled={p.deployments.length === 0}
    >
      <div className="flex items-center gap-xs">
        <Select.Label className="type-body-sm text-subtle">
          Deployment
        </Select.Label>
        <Select.Trigger size="sm" className="w-fit max-w-full type-mono-xs">
          <Select.Value placeholder="None yet" />
          <Select.Icon />
        </Select.Trigger>
      </div>
      <Select.Portal>
        <Select.Positioner>
          <Select.Popup>
            <Select.List>
              {items.map((d) => (
                <Select.Item key={d.value} value={d.value}>
                  <Select.ItemText className="type-mono-xs">
                    {d.label}
                  </Select.ItemText>
                  <Select.ItemIndicator />
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
};

export default BaseInteract;
