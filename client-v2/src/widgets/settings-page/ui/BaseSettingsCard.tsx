import type { ReactNode } from "react";

import { SETTINGS_CARD, SETTINGS_CARD_TITLE } from "@/shared/ds/settings-card";

interface BaseSettingsCardProps {
  /** A small title over the card, when a section holds more than one */
  title?: string;
  children: ReactNode;
}

/** A group of rows on one filled card: no border, a hairline under each row
 * but the last, inset like the design system's list draws it */
const BaseSettingsCard = ({ title, children }: BaseSettingsCardProps) => (
  <div className="flex flex-col gap-xs">
    {title && (
      // A quiet label, so the section's own title and line stay the only
      // block of text above the cards
      <h3 className={SETTINGS_CARD_TITLE}>{title}</h3>
    )}
    <div className={SETTINGS_CARD}>{children}</div>
  </div>
);

export default BaseSettingsCard;
