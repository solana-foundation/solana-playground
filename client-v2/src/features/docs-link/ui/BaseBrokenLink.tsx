import { Button } from "@solana/ui/button";
import type { FC } from "react";

import {
  StageEmpty,
  StageEmptyDescription,
  StageEmptyTitle,
} from "@/shared/ds/stage-empty";

export interface BaseBrokenLinkProps {
  /** Where "Back to the docs" goes */
  backHref: string;
  onHome: () => void;
}

/** What a docs link that does not decode opens instead of a project */
const BaseBrokenLink: FC<BaseBrokenLinkProps> = ({ backHref, onHome }) => (
  <StageEmpty data-ds id="docs-link-broken">
    <StageEmptyTitle>This link is broken</StageEmptyTitle>
    <StageEmptyDescription>
      Playground couldn't read the code in this link. It may have been cut off
      when it was copied. Open the page in the docs again and use its Open in
      Playground button.
    </StageEmptyDescription>
    <div className="mt-lg flex gap-2xs">
      <Button
        id="docs-link-back"
        variant="primary"
        render={<a href={backHref} />}
      >
        Back to the docs
      </Button>
      <Button id="docs-link-home" variant="tertiary" onClick={onHome}>
        Go to Home
      </Button>
    </div>
  </StageEmpty>
);

export default BaseBrokenLink;
