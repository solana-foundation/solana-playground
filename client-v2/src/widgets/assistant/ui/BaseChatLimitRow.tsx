import type { ChatLimitExceeded } from "@/features/persistence";

import { chatLimitText } from "../model/chat-limit";
import { Notice } from "./Notice";

export interface BaseChatLimitRowProps {
  limit: ChatLimitExceeded;
}

/**
 * The line above the composer while the account is at a conversation cap
 * (HOO-2882). Not a thread item: a notice in the thread is stored and pushed
 * with it, which is exactly what the account has no room for.
 */
export function BaseChatLimitRow({ limit }: BaseChatLimitRowProps) {
  return (
    // The composer's own inset (`AssistantComposer`), so the two rows line up
    <div className="shrink-0 px-md pt-xs">
      <Notice
        id="assistant-chat-limit"
        tone="warning"
        role="status"
        title="Conversations are not syncing"
      >
        {chatLimitText(limit)}
      </Notice>
    </div>
  );
}
