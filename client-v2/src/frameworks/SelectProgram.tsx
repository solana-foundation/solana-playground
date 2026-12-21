import { RiInformationFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import type { FC } from "react";
import { useState } from "react";

import { cn } from "@/shared/lib/utils";
import { DsModalFrame } from "@/widgets/overlays";

interface SelectProgramProps {
  /** Program names to select from */
  programNames: string[];
}

export const SelectProgram: FC<React.PropsWithChildren<SelectProgramProps>> = ({
  programNames,
}) => {
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <DsModalFrame
      name="select-program"
      title="Select the program to import"
      buttonProps={{
        text: "Select",
        onSubmit: () => selected,
      }}
    >
      <div className="max-w-[32rem]">
        <Alert.Root tone="info" role="note">
          <RiInformationFill aria-hidden="true" />
          <Alert.Description className="type-body-sm">
            Multiple programs have been found but playground currently supports
            one program per project.
          </Alert.Description>
        </Alert.Root>

        <div className="mt-lg">
          {programNames.map((name) => (
            <div
              key={name}
              className={cn(
                "my-md cursor-pointer rounded-card border px-lg py-xs type-body-sm-strong transition-colors hover:text-strong",
                name === selected
                  ? "border-default-selected text-strong"
                  : "border-default text-subtle hover:border-default-hover"
              )}
              onClick={() => setSelected((s) => (s === name ? null : name))}
            >
              {name}
            </div>
          ))}
        </div>
      </div>
    </DsModalFrame>
  );
};
