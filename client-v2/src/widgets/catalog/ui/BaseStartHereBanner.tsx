/* eslint-disable unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94 */
import { RiArrowRightLine, RiCheckLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { Banner } from "../model/banner";
import { IsoVoxels } from "./art/IsoVoxels";
import type { CardOpen } from "./BaseCatalogGrid";

export interface BaseStartHereBannerProps {
  banner: Banner;
  /** The banner's Open, while it runs or once it failed; none otherwise */
  open?: CardOpen;
  /** An Open runs: the banner waits for it */
  busy: boolean;
  /** Open the tutorial; a failure comes back as `open`, so this never rejects for one */
  onOpen: () => Promise<void>;
}

/** The banner's width, in px, from which the sculpture stands beside the words */
const WIDE_MIN = 640;

/**
 * The tutorial a new developer begins with, as the tutorial-v2 prototype
 * draws it (`ui/StartHereBanner.tsx`): the words on the left, the brand mark
 * as a voxel sculpture beside them, or hung from the top right corner under
 * 640 px. Fresh it invites a start, started it names the next step with a
 * meter, completed it says so and offers Open again.
 */
const BaseStartHereBanner = ({
  banner: b,
  open,
  busy,
  onOpen,
}: BaseStartHereBannerProps) => {
  const titleId = useId();
  const box = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(true);
  // Measured before paint, so a narrow banner never draws the wide sculpture
  // first and replays it in the corner
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWide(el.getBoundingClientRect().width >= WIDE_MIN);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) =>
      setWide(e.contentRect.width >= WIDE_MIN)
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const press = () => onOpen().catch(reportButtonFailure(`open ${b.title}`));

  return (
    <section
      ref={box}
      data-ds
      aria-labelledby={titleId}
      className="relative mb-lg overflow-hidden rounded-card bg-emphasized"
    >
      <IsoVoxels corner={!wide} />
      <div className="relative p-3xl max-md:p-xl">
        {/* The words keep to where the sculpture has faded out */}
        <div className="max-w-[19rem] min-w-0">
          <p
            className={`flex items-center gap-2xs type-caption ${
              b.state === "fresh" ? "text-brand" : "text-subtle"
            }`}
          >
            {b.state === "completed" ? (
              <span
                aria-hidden="true"
                className="flex size-4 items-center justify-center rounded-full bg-green-muted text-green"
              >
                <RiCheckLine className="size-icon-xs" />
              </span>
            ) : null}
            {b.label}
          </p>
          <h2 id={titleId} className="mt-xs type-heading-xl text-strong">
            {b.title}
          </h2>
          <p className="mt-xs max-w-[44ch] type-body-sm text-balance text-subtle">
            {b.line}
          </p>
          {b.state === "started" ? (
            <div className="mt-md flex max-w-xs items-center gap-md">
              <span
                aria-hidden="true"
                className="h-[3px] flex-1 overflow-hidden rounded-[2px] bg-emphasized"
              >
                <span
                  className="block h-full bg-primary"
                  style={{ width: `${(b.meter.done / b.meter.of) * 100}%` }}
                />
              </span>
              <span className="type-body-xs text-subtle">
                {`${b.meter.done} of ${b.meter.of}`}
              </span>
            </div>
          ) : null}
          {b.state === "fresh" ? (
            <p className="mt-md type-body-xs text-subtle">
              <span className="max-md:hidden">{b.meta}</span>
              {/* A phone's column takes the facts that decide a start; the
                  framework and the author are on the card below */}
              <span className="md:hidden">{b.phoneMeta}</span>
            </p>
          ) : null}
          <div className="mt-2xl flex flex-wrap items-center gap-x-lg gap-y-xs">
            {b.action === "Open again" ? (
              // The quiet action: words and an arrow, no fill
              <Button
                variant="ghost"
                trim="start"
                disabled={busy}
                onClick={press}
                endIcon={<RiArrowRightLine aria-hidden="true" />}
              >
                Open again
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={busy}
                onClick={press}
                className="max-md:w-full"
              >
                {b.action}
              </Button>
            )}
          </div>
          {open?.state === "running" && open.text ? (
            <p className="mt-xs type-body-xs text-subtle">{open.text}</p>
          ) : null}
          {open?.state === "failed" ? (
            <p role="alert" className="mt-xs type-body-xs text-danger">
              {open.message}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
};

export default BaseStartHereBanner;
