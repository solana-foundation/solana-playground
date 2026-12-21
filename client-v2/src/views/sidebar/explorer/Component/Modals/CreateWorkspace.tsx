import type { FC } from "react";
import { useState } from "react";

import { FormError } from "@/shared/ds/form-error";
import { NameField } from "@/shared/ds/name-field";
import { cn } from "@/shared/lib/utils";
import { DsModalFrame } from "@/widgets/overlays";

import Img from "../../../../../components/Img";
import type { Fn, Framework as FrameworkType } from "../../../../../utils";
import { PgExplorer, PgFramework } from "../../../../../utils";
import { useLimitRefusal } from "./useLimitRefusal";

export const CreateWorkspace = () => {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<FrameworkName | null>(null);
  const { limitError, guard } = useLimitRefusal();

  const createWorkspace = async () => {
    const { getDefaultFiles, defaultOpenFile } = PgFramework.get(selected!);
    const { files } = await getDefaultFiles();
    await PgExplorer.createWorkspace(name, { files, defaultOpenFile });
  };

  return (
    <DsModalFrame
      name="create-workspace"
      buttonProps={{
        text: "Create",
        onSubmit: guard(createWorkspace),
        disabled: !!error || !selected,
      }}
    >
      <div className="flex flex-col justify-center gap-lg">
        <FormError data-testid="explorer-limit-error">{limitError}</FormError>
        <NameField
          autoFocus
          label="Project name"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          validator={PgExplorer.isWorkspaceNameValid}
          error={error}
          setError={setError}
          placeholder="my project..."
        />

        <div className="flex flex-col gap-xs">
          <div className="type-label-md text-strong">Choose a framework</div>
          <div className="flex flex-wrap gap-md">
            {PgFramework.all.map((f) => (
              <Framework
                key={f.name}
                isSelected={selected === f.name}
                select={() =>
                  setSelected((s) => (s === f.name ? null : f.name))
                }
                {...f}
              />
            ))}
          </div>
        </div>
      </div>
    </DsModalFrame>
  );
};

interface FrameworkProps extends FrameworkType {
  isSelected: boolean;
  select: Fn;
}

const Framework: FC<React.PropsWithChildren<FrameworkProps>> = ({
  name,
  language,
  icon,
  circleImage,
  isSelected,
  select,
}) => (
  <div
    className={cn(
      "group w-fit cursor-pointer rounded-card border p-lg transition-colors",
      isSelected
        ? "border-default-selected"
        : "border-default hover:border-default-hover"
    )}
    onClick={select}
  >
    <div
      className={cn(
        "flex size-[7rem] items-center [&>img]:w-full",
        circleImage && "[&>img]:rounded-full"
      )}
    >
      <Img src={icon} alt={name} />
    </div>
    <div
      className={cn(
        "mt-md text-center type-body-sm-strong group-hover:text-strong",
        isSelected ? "text-strong" : "text-subtle"
      )}
    >
      {name}({language})
    </div>
  </div>
);
