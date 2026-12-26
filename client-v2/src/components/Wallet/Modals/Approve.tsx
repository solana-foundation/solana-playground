import type { FC } from "react";

import { DsModalFrame } from "@/widgets/overlays";

interface ApproveProps {}

// TODO:
const Approve: FC<React.PropsWithChildren<ApproveProps>> = () => {
  const handleApprove = () => {};

  return (
    <DsModalFrame
      name="wallet-approve"
      title
      buttonProps={{ text: "Approve", onSubmit: handleApprove }}
    >
      <p>Approve tx</p>
    </DsModalFrame>
  );
};

export default Approve;
