import { Button } from "@solana/ui/button";

import { STALE_RELEASE_MESSAGE } from "@/shared/lib/stale-release";

type CrashFallbackProps = {
  /** What the button does; the page's own reload unless a test passes one */
  reload?: () => void;
  /** The failure is a chunk of an older release the deploy removed (HOO-3026) */
  isStale?: boolean;
};

/**
 * What the app shows when a render throws past every boundary: Spec 08's
 * fallback (ANY-00) for the whole app. Nothing is left on screen to retry
 * from, so it offers a reload. The boundary that shows it sits outside every
 * provider, the theme's included, so it uses only what needs none: the
 * design system's tokens and `Button`. The `data-mode="dark"` round it
 * picks the product's ground, so a crash is no white flash. Its layout waits
 * on the designers. With `isStale`, nothing broke: the tab runs a release
 * whose code a deploy replaced, and it says so.
 */
export const CrashFallback = ({
  reload = () => window.location.reload(),
  isStale = false,
}: CrashFallbackProps) => (
  <div data-mode="dark" className="fixed inset-0">
    <main data-ds className="grid h-full place-items-center bg-page p-lg">
      <div
        role="alert"
        className="flex max-w-[28rem] flex-col items-start gap-md"
      >
        <p className="type-body-sm text-strong">
          {isStale
            ? STALE_RELEASE_MESSAGE
            : "Playground stopped for a reason we can't name. Reload the page."}
        </p>
        <Button variant="tertiary" onClick={reload}>
          Reload
        </Button>
      </div>
    </main>
  </div>
);
