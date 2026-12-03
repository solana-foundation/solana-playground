import { RiEmotionUnhappyFill, RiInformationFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { useEffect } from "react";

import { DsModalFrame, useModalId } from "@/widgets/overlays";

import Markdown from "../../../components/Markdown";
import { PgCommon, PgConnection, PgView } from "../../../utils";

/** How each `PgCommon.getOS` answer is written in the steps */
const OS_LABEL: Record<
  NonNullable<ReturnType<typeof PgCommon.getOS>>,
  string
> = {
  Windows: "Windows",
  MacOS: "macOS",
  Linux: "Linux",
};

/** Surfpool's steps: its own install and `surfpool start` */
const SURFPOOL_STEPS = `**1. Install Surfpool:**

\`\`\`sh
curl -sL https://run.surfpool.run/ | bash
\`\`\`

[Other installation methods](https://docs.surfpool.run)

**2. Start Surfpool:**

\`\`\`sh
surfpool start
\`\`\`
`;

/**
 * The note shown while a local network does not answer: Localnet's steps
 * (`solana-test-validator`), or Surfpool's when its chip is the one picked
 */
export const Local = ({ surfpool = false }: { surfpool?: boolean }) => {
  const os = PgCommon.getOS();
  const network = surfpool ? "Surfpool" : "Localnet";
  const id = useModalId();

  // Close when connected; by id, as another dialog may sit on this one
  useEffect(() => {
    const { dispose } = PgConnection.onDidChangeIsConnected((isConnected) => {
      if (isConnected) PgView.closeModal(undefined, id);
    });
    return dispose;
  }, [id]);

  return (
    <DsModalFrame
      name="localnet-unreachable"
      title={`Connect to ${network}`}
      // No field to land on, so the header's Close would be ringed on open
      openFocus="dialog"
    >
      <Alert.Root tone="danger" role="alert">
        <RiEmotionUnhappyFill aria-hidden="true" />
        <Alert.Description className="type-body-sm">
          Unable to connect to {network}
        </Alert.Description>
      </Alert.Root>

      <div className="pt-lg pb-xs">
        <div className="type-body-sm-strong">How to connect</div>
        <div className="mt-xs type-body-xs text-subtle">
          Here are the steps for connecting to {network} from Playground.
        </div>

        {/* The markdown sheet resets its own margin, unlayered, so the gap
            sits on a wrapper */}
        <div className="mt-2xl">
          <Markdown codeFontOnly>
            {surfpool
              ? SURFPOOL_STEPS
              : require("./steps.md")
                  .replace("<OS_NAME>", (os && OS_LABEL[os]) ?? "Other")
                  .replace(
                    "<OS_INSTALLATION>",
                    os === "Windows"
                      ? require("./install-windows.md")
                      : require("./install-unix.md")
                  )}
          </Markdown>
        </div>

        <Issues />
      </div>
    </DsModalFrame>
  );
};

const Issues = () => {
  const browser = PgCommon.getBrowser();
  // eslint-disable-next-line unicorn/no-null -- tsc rejects a component that may return undefined (TS2786)
  if (browser === "Firefox") return null;

  return (
    <div className="mt-lg">
      <Alert.Root tone="info" role="note">
        <RiInformationFill aria-hidden="true" />
        <Alert.Description
          render={<div />}
          className="flex flex-col gap-lg type-body-sm"
        >
          <p>
            If you have a running test validator, it means your browser is
            blocking localhost access and you'll need to enable it in order to
            connect.
          </p>
          {browser === "Brave" && (
            <p>
              For <strong>Brave Browser</strong>: Click the Brave icon at the
              right side of the browser URL bar and drop the shields for this
              website.
            </p>
          )}
        </Alert.Description>
      </Alert.Root>
    </div>
  );
};
