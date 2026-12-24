import {
  RiArrowRightUpLine,
  RiBugLine,
  RiMessage2Line,
} from "@remixicon/react";
import { Menu } from "@solana/ui/menu";

import type { GithubLink } from "../lib/github-links";
import { GITHUB_LINKS } from "../lib/github-links";

export interface BaseFeedbackMenuItemsProps {
  /** Offers "Share feedback": only where a send can succeed */
  canShare: boolean;
  onShare: () => void;
  onGithub: (link: GithubLink) => void;
}

/**
 * The feedback entries, for a menu someone else owns (the account menu).
 * "Suggest an idea" is the form's alone: the prototype's menu has no such row
 */
export const BaseFeedbackMenuItems = ({
  canShare,
  onShare,
  onGithub,
}: BaseFeedbackMenuItemsProps) => (
  <>
    {canShare && (
      <Menu.Item onClick={onShare}>
        <RiMessage2Line /> Share feedback
      </Menu.Item>
    )}
    <Menu.LinkItem
      closeOnClick
      href={GITHUB_LINKS.bug}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => onGithub("bug")}
    >
      <RiBugLine /> Report a bug
      <RiArrowRightUpLine aria-hidden className="ms-auto text-subtle" />
    </Menu.LinkItem>
  </>
);
