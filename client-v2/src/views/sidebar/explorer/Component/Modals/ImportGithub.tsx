import {
  RiExternalLinkLine,
  RiEyeFill,
  RiEyeLine,
  RiFolderDownloadFill,
  RiFolderDownloadLine,
  RiGithubFill,
  RiGithubLine,
  RiInformationFill,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Link } from "@solana/ui/link";
import type { FC } from "react";
import { useState } from "react";

import { importGist, isGistUrl } from "@/features/gist";
import { trackImport } from "@/features/project-files";
import { AsyncButton } from "@/shared/ds/async-button";
import { FormError } from "@/shared/ds/form-error";
import { NameField } from "@/shared/ds/name-field";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { cn } from "@/shared/lib/utils";
import { DsModalFrame, SubmitCancelled, useModalId } from "@/widgets/overlays";

import Img from "../../../../../components/Img";
import type { Framework } from "../../../../../utils";
import {
  ImportCancelledError,
  PgCommon,
  PgFramework,
  PgGithub,
  PgRouter,
  PgView,
} from "../../../../../utils";
import { IMPORTED } from "./imported";
import { useLimitRefusal } from "./useLimitRefusal";

const ImportIcon = icon(RiFolderDownloadLine, RiFolderDownloadFill);
const ShowIcon = icon(RiEyeLine, RiEyeFill);
const GithubIcon = icon(RiGithubLine, RiGithubFill);

export const ImportGithub = () => {
  // Handle user input
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const { limitError, guard } = useLimitRefusal();

  return (
    <DsModalFrame
      name="import-github"
      title
      buttonProps={{
        text: "Import",
        onSubmit: guard(async () => {
          try {
            await PgCommon.transition(
              isGistUrl(url)
                ? importGist(url, "dialog")
                : trackImport(() => PgGithub.import(url), "github")
            );
            return IMPORTED;
          } catch (e) {
            // Closing the program choice is the user changing their mind,
            // not a failure: the import dialog stays, quietly
            if (e instanceof ImportCancelledError) throw new SubmitCancelled();
            throw e;
          }
        }),
        disabled: !!error,
      }}
    >
      <div className="flex flex-col gap-lg">
        <FormError data-testid="explorer-limit-error">{limitError}</FormError>
        <NameField
          autoFocus
          label="GitHub or gist URL"
          value={url}
          onChange={(ev) => setUrl(ev.target.value)}
          validator={isImportableUrl}
          error={error}
          setError={setError}
          placeholder="https://github.com/... or https://gist.github.com/..."
        />

        <div className="type-body-xs break-all text-subtle">
          Projects can be imported or viewed from their GitHub URL, or from the
          URL of a gist.
        </div>

        <div className="flex flex-col gap-xs">
          <div className="type-label-md text-strong">Examples</div>
          <div>
            {PgFramework.all.map(
              (framework) =>
                framework.githubExample && (
                  <Example
                    key={framework.name}
                    guard={guard}
                    name={framework.name}
                    icon={framework.icon}
                    circleImage={framework.circleImage}
                    example={framework.githubExample}
                  />
                )
            )}
          </div>
        </div>

        <Alert.Root tone="info">
          <RiInformationFill aria-hidden />
          <Alert.Description className="type-body-sm flex min-w-0 flex-1 flex-col gap-lg">
            <span>
              Program repositories can be viewed in playground at /github/
              followed by their GitHub path. For example, from{" "}
              <ExternalLink href={GITHUB_PROGRAM_URL}>
                this repository
              </ExternalLink>
              :
            </span>

            <span className="break-all">
              <ExternalLink href={VIEW_URL}>{VIEW_URL}</ExternalLink>
            </span>
          </Alert.Description>
        </Alert.Root>
      </div>
    </DsModalFrame>
  );
};

/** A link out of the app: a new tab, marked with the external glyph */
const ExternalLink = ({
  href,
  children,
}: {
  href: string;
  children: string;
}) => (
  <Link href={href} target="_blank" rel="noopener noreferrer">
    {children}
    <RiExternalLinkLine aria-hidden className="ms-1 inline size-icon-sm" />
  </Link>
);

/** A repository URL goes to repository import, a gist URL to gist import */
const isImportableUrl = (url: string) =>
  PgGithub.isValidUrl(url) || isGistUrl(url);

const GITHUB_PROGRAM_URL =
  "https://github.com/solana-foundation/program-examples/tree/main/basics/create-account/anchor";

/** The explainer's example: where the app opens that repository */
const VIEW_URL = PgRouter.getPathUrl(PgGithub.routePath(GITHUB_PROGRAM_URL));

interface ExampleProps {
  /** The framework's name, icon and image shape */
  name: Framework["name"];
  icon: Framework["icon"];
  circleImage: Framework["circleImage"];
  /** The framework's example, so the row never reads an absent one */
  example: NonNullable<Framework["githubExample"]>;
  /** The dialog's limit guard: a file over a limit shows in its `FieldError` */
  guard: ReturnType<typeof useLimitRefusal>["guard"];
}

const Example: FC<ExampleProps> = ({
  name,
  icon: logo,
  circleImage,
  example,
  guard,
}) => {
  const id = useModalId();
  const title = `${name} – ${example.name}`;
  return (
    // The name on its own line and the buttons under it: beside the buttons a
    // name has no room, and rows of different lengths wrap unevenly
    <div data-testid="github-example" className="flex flex-col gap-xs py-xs">
      <div className="flex min-w-0 items-center gap-xs">
        <Img
          src={logo}
          className={cn("size-icon-sm shrink-0", circleImage && "rounded-full")}
        />
        <span
          title={title}
          className="truncate type-body-sm-strong text-subtle"
        >
          {title}
        </span>
      </div>

      <div className="flex flex-wrap gap-2xs">
        <AsyncButton
          type="button"
          size="sm"
          variant="tertiary"
          endIcon={<ImportIcon aria-hidden />}
          onClick={async () => {
            try {
              await guard(() =>
                trackImport(() => PgGithub.import(example.url), "github")
              )();
            } catch (e) {
              // Closing the program selection is a choice, not a failure; a
              // file over a limit is shown in the dialog, as for a URL
              if (e instanceof ImportCancelledError) return;
              if (e instanceof SubmitCancelled) return;
              throw e;
            }
            PgView.closeModal(IMPORTED, id);
          }}
          onError={reportButtonFailure("import the program")}
        >
          Import
        </AsyncButton>

        <Button
          type="button"
          size="sm"
          variant="tertiary"
          endIcon={<ShowIcon aria-hidden />}
          onClick={() => {
            PgRouter.navigate(PgGithub.routePath(example.url));
            PgView.closeModal(IMPORTED, id);
          }}
        >
          Open
        </Button>

        <Button
          size="sm"
          variant="tertiary"
          endIcon={<GithubIcon aria-hidden />}
          nativeButton={false}
          // It goes to GitHub: a link that looks like a button, so it reads,
          // opens in a new tab and is listed as a link
          role="link"
          render={
            // eslint-disable-next-line jsx-a11y/anchor-has-content -- the button fills it
            <a href={example.url} target="_blank" rel="noopener noreferrer" />
          }
        >
          Open in GitHub
        </Button>
      </div>
    </div>
  );
};
