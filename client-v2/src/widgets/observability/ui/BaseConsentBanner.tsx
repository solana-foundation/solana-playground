import { Button } from "@solana/ui/button";
import { Link } from "@solana/ui/link";

import { PRIVACY_POLICY_URL } from "@/shared/config/links";

interface BaseConsentBannerProps {
  onDecline: () => void;
  onAllow: () => void;
}

/**
 * The question Playground asks a visitor once, at the foot of the window
 * (`analytics-consent`). It only draws: the choice is stored and tracked by
 * `ConsentBanner`. A design-system area, on the floating surface; "Privacy
 * policy" opens in a new tab.
 */
export const BaseConsentBanner = ({
  onDecline,
  onAllow,
}: BaseConsentBannerProps) => (
  <div
    data-ds
    className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-lg pb-lg"
  >
    <section
      aria-label="Analytics consent"
      className="pointer-events-auto mx-auto flex max-w-160 flex-col gap-md rounded-card bg-floating p-lg text-strong shadow-elevation-3 sm:flex-row sm:items-center sm:gap-lg"
    >
      <p className="flex-1 type-body-xs">
        Playground uses Google Analytics to see which features people use. Allow
        it?{" "}
        <Link
          href={PRIVACY_POLICY_URL}
          target="_blank"
          rel="noopener noreferrer"
          color="neutral"
        >
          Privacy policy
        </Link>
      </p>
      <div className="flex shrink-0 justify-end gap-2xs">
        <Button variant="tertiary" onClick={onDecline}>
          Decline
        </Button>
        <Button variant="primary" onClick={onAllow}>
          Allow
        </Button>
      </div>
    </section>
  </div>
);
