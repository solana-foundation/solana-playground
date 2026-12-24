export interface BaseAskedBubbleProps {
  text: string;
}

/**
 * What the learner asked the live assistant, or what Explain asked for them:
 * the "you" pill's look, with the text as written, as the assistant panel
 * shows it. Its lines stay lines and a long one wraps, so a build log's
 * fence and backticks read as sent and never push the feed sideways;
 * `BaseYouPill`'s chips are for the lesson's own short picks
 */
const BaseAskedBubble = ({ text }: BaseAskedBubbleProps) => (
  <p className="ms-auto w-fit max-w-[85%] rounded-card bg-emphasized px-md py-xs type-body-md whitespace-pre-wrap text-strong [overflow-wrap:anywhere]">
    {text}
  </p>
);

export default BaseAskedBubble;
