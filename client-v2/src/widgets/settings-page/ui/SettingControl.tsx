import { Badge } from "@solana/ui/badge";
import { Select } from "@solana/ui/select";
import { Switch } from "@solana/ui/switch";
import type { FC } from "react";
import { Fragment, useMemo } from "react";

import { useRenderOnChange } from "@/hooks";
import { SEGMENTED_ITEM, SEGMENTED_TRACK } from "@/shared/ds/segmented-look";
import { Segmented, SegmentedItem } from "@/shared/ui/segmented";
import type { RequiredKey, Setting as SettingType } from "@/utils";
import { PgCommon, PgView } from "@/utils";
import { CustomSetting } from "@/views/flow/settings/CustomSetting";

import { COMING_SOON } from "../model/sections";

type SettingSetterProps = SettingType & {
  /** The control's id, which the row's label points at */
  controlId?: string;
  /** A few named choices side by side instead of a select */
  segmented?: boolean;
  /** Shown but not settable, for a setting whose feature is not finished */
  disabled?: boolean;
  /** Values listed but not selectable, each tagged {@link COMING_SOON} */
  notReady?: readonly string[];
};

/**
 * The control that sets one setting: a select when it has values (or a
 * segmented control when asked), else a switch
 */
export const SettingControl: FC<
  React.PropsWithChildren<SettingSetterProps>
> = ({ values, segmented, ...props }) => {
  useRenderOnChange(props.onChange);
  if (values && segmented) {
    return <SettingSetterSegmented values={values} {...props} />;
  }
  if (values) return <SettingSetterSelect values={values} {...props} />;
  return <SettingSetterSwitch {...props} />;
};

type SettingSetterSegmentedProps = RequiredKey<
  Omit<SettingSetterProps, "segmented">,
  "values"
>;

/** A setting with a few plain values, all in sight */
const SettingSetterSegmented: FC<SettingSetterSegmentedProps> = ({
  values,
  name,
  controlId,
  disabled,
  getValue,
  setValue,
}) => (
  <Segmented
    variant="boxed"
    className={SEGMENTED_TRACK}
    aria-label={name}
    disabled={disabled}
    value={getValue()}
    onValueChange={(v) => {
      // A press on the current choice clears a toggle group; a setting keeps it
      if (v) setValue(v);
    }}
  >
    {PgCommon.callIfNeeded(values)
      .map(convertValue)
      .map((o) =>
        isGroup(o) ? null : (
          <SegmentedItem
            key={o.value}
            value={o.value}
            // The row's label names this id, and a label can target a
            // button but not the group's div: the current choice takes it.
            // A label outranks a button's text in its name, so the chip names
            // itself; the group carries the setting's name
            id={o.value === getValue() ? controlId : undefined}
            aria-label={o.label}
            className={`${SEGMENTED_ITEM} max-md:h-11 max-md:px-4`}
          >
            {o.label}
          </SegmentedItem>
        )
      )}
  </Segmented>
);

type SettingSetterSelectProps = RequiredKey<SettingSetterProps, "values">;

type Option = { label: string; value: string };
type Group = { label: string; options: Option[] };
type Entry = Option | Group;

const isGroup = (e: Entry): e is Group => "options" in e;

/**
 * Stands for the "Custom" row. An empty string cannot: no setting may have
 * one as its default, and `""` stands for a stored value no option has.
 */
const CUSTOM_VALUE = "__custom__";

export const SettingSetterSelect: FC<
  React.PropsWithChildren<SettingSetterSelectProps>
> = (setting) => {
  const entries = useMemo(() => {
    const options: Entry[] = PgCommon.callIfNeeded(setting.values).map(
      convertValue
    );
    if (setting.custom) options.push({ label: "Custom", value: CUSTOM_VALUE });

    return options;
  }, [setting.values, setting.custom]);

  const value =
    findOption(entries, setting.getValue())?.value ??
    (setting.custom ? CUSTOM_VALUE : undefined);

  const openCustom = () => {
    if (setting.custom?.Component) PgView.setModal(setting.custom.Component);
    else PgView.setModal(<CustomSetting setting={setting} />);
  };

  const renderOption = (o: Option) => {
    // Picking the Custom row while it is current still fires `onValueChange`,
    // which opens `CustomSetting`, how the user edits the custom value they have
    const isNotReady = setting.notReady?.includes(o.value) ?? false;
    return (
      <Select.Item key={o.value} value={o.value} disabled={isNotReady}>
        <Select.ItemText>{o.label}</Select.ItemText>
        {isNotReady && (
          <Badge size="sm" className="ms-xs">
            {COMING_SOON}
          </Badge>
        )}
        <Select.ItemIndicator />
      </Select.Item>
    );
  };

  return (
    <Select.Root
      disabled={setting.disabled}
      // The trigger names the picked row while the list is closed
      items={entries.flatMap((e) => (isGroup(e) ? e.options : [e]))}
      // A stored value no option has, and no Custom row to stand for it:
      // `""` keeps the select controlled and shows the empty trigger
      value={value ?? ""}
      onValueChange={(v) => {
        if (v === CUSTOM_VALUE) openCustom();
        else setting.setValue(v as string);
      }}
    >
      <Select.Trigger
        id={setting.controlId}
        aria-label={setting.name}
        size="sm"
        className="w-full"
      >
        <Select.Value />
        <Select.Icon />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner>
          <Select.Popup>
            <Select.List>
              {entries.map((e, index) =>
                isGroup(e) ? (
                  <Fragment key={e.label}>
                    {index > 0 && <Select.Separator />}
                    <Select.Group>
                      <Select.GroupLabel>{e.label}</Select.GroupLabel>
                      {e.options.map(renderOption)}
                    </Select.Group>
                  </Fragment>
                ) : (
                  renderOption(e)
                )
              )}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
};

/**
 * Convert the setting value to make it compatible with the `Select` component.
 *
 * @param v the value to convert
 * @returns the converted value
 */
const convertValue = (v: any): Entry => {
  if (typeof v === "object") {
    if (v.value) return { label: v.name, value: v.value };
    if (v.values) return { label: v.name, options: v.values.map(convertValue) };
    throw new Error(`Invalid option value: ${v}`);
  }

  return { label: PgCommon.toTitleFromKebab(v), value: v };
};

/**
 * Recursively try to find the option based on the value set.
 *
 * @param entries options and groups
 * @param v value
 * @returns the option if found
 */
const findOption = (entries: Entry[], v: unknown): Option | undefined => {
  for (const entry of entries) {
    if (isGroup(entry)) {
      const res = findOption(entry.options, v);
      if (res) return res;
    } else if (entry.value === v) {
      return entry;
    }
  }
  return undefined;
};

type SettingSetterSwitchProps = Omit<SettingSetterProps, "values">;

const SettingSetterSwitch: FC<
  React.PropsWithChildren<SettingSetterSwitchProps>
> = ({ name, controlId, disabled, getValue, setValue }) => (
  <Switch.Root
    size="sm"
    id={controlId}
    aria-label={name}
    // A setting that is not finished cannot be turned on; one already on
    // from before can still be turned off, so it never holds the user there
    disabled={disabled && !getValue()}
    checked={getValue()}
    onCheckedChange={(checked) => setValue(checked)}
  >
    <Switch.Thumb />
  </Switch.Root>
);
