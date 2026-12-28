import { RiArrowLeftLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import type { FC } from "react";
import { Fragment } from "react";
import { Link as RouterLink } from "react-router";

import type { BaseStartButtonProps } from "@/entities/tutorial";
import { BaseStartButton } from "@/entities/tutorial";
import { Markdown } from "@/shared/ds/markdown";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { PgTutorial } from "../../../utils";
import Link from "../../Link";
import TutorialDetails from "../TutorialDetails";
import type { TutorialAboutComponentProps } from "../types";

export const About: FC<
  React.PropsWithChildren<TutorialAboutComponentProps>
> = ({ about, isStarted, start }) => {
  const tutorial = PgTutorial.current!;
  const progress = progressOf(PgTutorial.completed, isStarted);
  const onError = reportButtonFailure("start the tutorial");

  return (
    <div data-ds className="size-full overflow-auto">
      <div className="flex h-11 items-center px-xs">
        <Button
          variant="ghost"
          nativeButton={false}
          // A link that looks like a button: it opens a page, so it keeps a link's role
          role="link"
          render={<RouterLink to="/tutorials" />}
          startIcon={<RiArrowLeftLine />}
        >
          Go back to tutorials
        </Button>
      </div>

      <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-2xl px-2xl pt-3xl pb-12 max-md:px-lg">
        <div className="flex flex-wrap items-start justify-between gap-lg">
          <div className="min-w-0">
            <h1 className="type-display-lg wrap-break-word text-strong">
              {tutorial.name}
            </h1>
            {tutorial.authors.length !== 0 && (
              <p className="mt-xs type-body-md text-subtle">
                by{" "}
                {tutorial.authors.map((author, i) => (
                  <Fragment key={i}>
                    {i !== 0 && ", "}
                    {author.link ? (
                      <Link href={author.link}>{author.name}</Link>
                    ) : (
                      <span>{author.name}</span>
                    )}
                  </Fragment>
                ))}
              </p>
            )}
          </div>

          <BaseStartButton
            progress={progress}
            onStart={start}
            onError={onError}
            className="max-md:hidden"
          />
        </div>

        <p className="max-w-prose type-body-md text-subtle">
          {tutorial.description}
        </p>

        <TutorialDetails
          details={[
            { kind: "level", data: tutorial.level },
            { kind: "framework", data: tutorial.framework },
            { kind: "languages", data: tutorial.languages },
            // TODO: Enable once there are more tutorials with various categories
            // { kind: "categories", data: tutorial.categories },
          ]}
        />

        <div>
          {typeof about === "string" ? (
            <Markdown linkable>{about}</Markdown>
          ) : (
            about
          )}
        </div>
      </div>

      {/* On a phone the action pins to the foot, as the prototype draws it */}
      <div className="sticky bottom-0 bg-linear-to-t from-(--base-page) from-60% px-lg pt-xl pb-lg md:hidden">
        <BaseStartButton
          progress={progress}
          onStart={start}
          onError={onError}
          className="w-full"
        />
      </div>
    </div>
  );
};

const progressOf = (
  isFinished: boolean | null,
  isStarted: boolean
): BaseStartButtonProps["progress"] => {
  if (isFinished) return "completed";
  if (isStarted) return "started";
  return "new";
};
