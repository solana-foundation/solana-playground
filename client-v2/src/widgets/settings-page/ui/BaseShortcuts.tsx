import { Kbd, KbdGroup } from "@/shared/ds/kbd";
import { SETTINGS_CARD } from "@/shared/ds/settings-card";

/** Spec 07, "The keyboard shortcuts list", by where each one works */
const SHORTCUTS: ReadonlyArray<[string, ReadonlyArray<[string, string[]]>]> = [
  [
    "Everywhere",
    [
      ["Open settings", ["Ctrl", ","]],
      ["Show or hide the console", ["Ctrl", "J"]],
    ],
  ],
  [
    "Learning shell",
    [
      ["Show or hide the sidebar", ["Ctrl", "B"]],
      ["Show or hide the assistant", ["Ctrl", "R"]],
      ["Show or hide files", ["Ctrl", "E"]],
    ],
  ],
  [
    "Editor",
    [
      ["Format the file", ["Ctrl", "S"]],
      ["Close the tab", ["Alt", "W"]],
    ],
  ],
  ["Terminal", [["Clear the terminal", ["Ctrl", "L"]]]],
  [
    "File explorer",
    [
      ["Create a file", ["Alt", "N"]],
      ["Rename", ["F2"]],
      ["Delete", ["Delete"]],
    ],
  ],
];

/** The hairlines start at the action column (padding, the where column, the gap): none under where it works */
const FROM_ACTION = "[&>:not(:last-child)]:after:start-36";

/** Read only, desktop only: a phone has no keyboard to speak of */
const BaseShortcuts = ({ mac }: { mac: boolean }) => (
  // One card per group, 2px apart. Where it works is a quiet first column,
  // named once per group
  <div className="flex flex-col gap-0.5">
    {SHORTCUTS.map(([where, list]) => (
      <ul
        key={where}
        aria-label={where}
        className={`${SETTINGS_CARD} ${FROM_ACTION}`}
      >
        {list.map(([action, keys], i) => (
          <li key={action} className="flex h-11 items-center gap-lg px-lg">
            <span
              className="w-28 shrink-0 type-body-xs text-subtle"
              aria-hidden={i > 0}
            >
              {i === 0 ? where : ""}
            </span>
            <span className="min-w-0 flex-1 type-body-xs text-strong">
              {action}
            </span>
            <KbdGroup>
              {keys.map((key) => (
                <Kbd key={key} className="type-body-xs">
                  {mac && key === "Ctrl" ? "⌘" : key}
                </Kbd>
              ))}
            </KbdGroup>
          </li>
        ))}
      </ul>
    ))}
  </div>
);

export default BaseShortcuts;
