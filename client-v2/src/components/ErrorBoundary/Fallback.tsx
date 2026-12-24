import { RiEmotionUnhappyFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import type { FC } from "react";

interface FallbackProps {
  /** Error that was thrown */
  error: Error;
}

const Fallback: FC<React.PropsWithChildren<FallbackProps>> = ({ error }) => (
  <Alert.Root tone="danger" role="alert">
    <RiEmotionUnhappyFill aria-hidden />
    <Alert.Description>
      <div>There was an unexpected error!</div>
      {error.message && <div>Reason: {error.message}</div>}
    </Alert.Description>
  </Alert.Root>
);

export default Fallback;
