import { RiInformationFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Field } from "@solana/ui/field";
import { Input } from "@solana/ui/input";
import type { FC } from "react";
import { useEffect, useRef, useState } from "react";

import Markdown from "@/components/Markdown";
import type { Setting } from "@/utils";
import { DsModalFrame } from "@/widgets/overlays";

interface CustomSettingProps {
  setting: Setting;
}

/**
 * Why `value` is refused: the parser's message, `true` for a parser that
 * answered `false` without one, `""` for a value it takes. The check the old
 * kit's `Input` ran on each change.
 */
const errorOf = (parse: (value: string) => unknown, value: string) => {
  try {
    return parse(value) === false ? true : "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};

export const CustomSetting: FC<React.PropsWithChildren<CustomSettingProps>> = ({
  setting,
}) => {
  // TODO: Make the `setting` variable's type have `custom` property
  const { custom } = setting;
  if (!custom) throw new Error(setting.id);

  const [value, setValue] = useState(() => {
    try {
      const stored = `${setting.getValue()}`;
      custom.parse(stored);
      return stored;
    } catch {
      return "";
    }
  });
  const [error, setError] = useState<string | boolean>("");

  // Select the full input value on mount
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.setSelectionRange(0, inputRef.current.value.length);
  }, []);

  return (
    <DsModalFrame
      name="custom-setting"
      title
      buttonProps={{
        text: "Set",
        onSubmit: () => setting.setValue(custom.parse(value)),
        disabled: !!error,
      }}
    >
      <div className="max-w-[25rem]">
        <Field.Root invalid={!!error}>
          <Field.Label>
            {setting.name}
            {custom.type ? ` (${custom.type})` : ""}
          </Field.Label>
          <Input
            ref={inputRef}
            autoFocus
            autoComplete="off"
            value={value}
            onChange={(ev) => {
              setError(errorOf(custom.parse, ev.target.value));
              setValue(ev.target.value);
            }}
            placeholder={custom.placeholder}
          />
          {typeof error === "string" && error && (
            <Field.Error match>{error}</Field.Error>
          )}
        </Field.Root>

        {custom.tip && (
          <Alert.Root tone="info" role="note" className="mt-lg">
            <RiInformationFill aria-hidden="true" />
            {/* The tip is Markdown, which draws its own blocks */}
            <Alert.Description render={<div />} className="type-body-sm">
              <Markdown codeFontOnly>{custom.tip}</Markdown>
            </Alert.Description>
          </Alert.Root>
        )}
      </div>
    </DsModalFrame>
  );
};
