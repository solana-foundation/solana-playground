import {
  RiAddLine,
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiPencilFill,
  RiPencilLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Tooltip } from "@solana/ui/tooltip";
import type { FC, ReactElement } from "react";
import { useMemo, useRef, useState } from "react";

import { createLogger } from "@/shared/lib/logger";

import type {
  SearchBarDropdownProps,
  SearchBarProps,
} from "../../../../../components/SearchBar";
import SearchBar from "../../../../../components/SearchBar";
import { useKeybind } from "../../../../../hooks";
import type {
  IdlType,
  Seed as SeedType,
} from "../../../../../utils/program-interaction";
import { PgProgramInteraction } from "../../../../../utils/program-interaction";
import InputLabel from "../InputLabel";
import InstructionInput from "./InstructionInput";
import { useInstruction } from "./InstructionProvider";

const log = createLogger("test:from-seed");

const EditIcon = icon(RiPencilLine, RiPencilFill);
const DeleteIcon = icon(RiDeleteBinLine, RiDeleteBinFill);

/** An icon button's label as a DS tooltip; the button keeps its `aria-label` */
const Tip = ({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger render={children} />
    <Tooltip.Portal>
      <Tooltip.Positioner>
        <Tooltip.Popup>{label}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

type FromSeedProps = {
  name: string;
} & SearchBarDropdownProps;

const FromSeed = ({ name, search }: FromSeedProps) => {
  const { values } = useInstruction().instruction;

  const [seeds, setSeeds] = useState<
    Array<
      | ({ state: "selecting" } & Partial<SeedType>)
      | ({ state: "selected" } & SeedType)
    >
  >(() => {
    // Restore if seeds are already set
    const acc = values.accounts.find((account) => account.name === name);
    if (acc && acc.generator.type === "From seed") {
      return acc.generator.seeds.map((seed) => ({
        state: "selected",
        ...seed,
      }));
    }
    return [{ state: "selecting" }];
  });

  // Get whether the seeds are set initially in order to decide whether to
  // show seed input dropdowns
  const [isDefault, initialSeedsLength] = useMemo(
    () => [seeds.at(0)?.state === "selecting", seeds.length],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const showSelectedSeedDropdown = useMemo(
    () => isDefault || initialSeedsLength !== seeds.length,
    [isDefault, initialSeedsLength, seeds.length]
  );

  // The seed program the account already derives with, which the IDL may name;
  // else the instruction's program. A new object either way, in order to avoid
  // accidentally updating the instruction program ID
  const account = values.accounts.find((acc) => acc.name === name);
  const programId = useRef(
    account?.generator.type === "From seed"
      ? { ...account.generator.programId }
      : { ...values.programId }
  );

  const generate = () => {
    try {
      const selectedSeeds = seeds.filter(
        (seed) => seed.state === "selected"
      ) as SeedType[];
      search({
        label: "Seed label",
        value: PgProgramInteraction.generateProgramAddressFromSeeds(
          selectedSeeds,
          PgProgramInteraction.generateValue(
            programId.current.generator,
            values
          ),
          values
        ).toBase58(),
        data: {
          seeds: selectedSeeds,
          programId: programId.current,
        },
      });
    } catch (e: any) {
      log.warn(`Failed to generate address from seeds: ${e.message}`);
    }
  };
  useKeybind("Enter", () => {
    if (document.activeElement?.nodeName !== "INPUT") generate();
  });

  return (
    // Its own design-system root: it is drawn inside SearchBar's popup, an
    // old-kit popover portalled outside the stage's `data-ds`
    <div data-ds className="flex flex-col gap-lg p-xs">
      <div className="flex flex-col gap-lg">
        {seeds.map((seed, index) => (
          <div key={index}>
            <div className="mb-1 flex w-full items-center justify-between">
              <InputLabel
                name={`seed(${index + 1})`}
                type={seed.state === "selected" ? seed.type.toString() : ""}
              />

              <div className="flex">
                {seed.state === "selected" && (
                  <Tip label="Edit seed">
                    <Button
                      onClick={() => {
                        setSeeds((prevSeeds) =>
                          prevSeeds.map((entry, i) => {
                            return i === index
                              ? { ...entry, state: "selecting" }
                              : entry;
                          })
                        );
                      }}
                      variant="ghost"
                      size="sm"
                      icon={<EditIcon />}
                      aria-label="Edit seed"
                    />
                  </Tip>
                )}
                <Tip label="Delete seed">
                  <Button
                    onClick={() => {
                      setSeeds((prevSeeds) =>
                        prevSeeds.filter((_, i) => i !== index)
                      );
                    }}
                    variant="ghost"
                    size="sm"
                    icon={<DeleteIcon />}
                    className="hover:text-danger"
                    aria-label="Delete seed"
                  />
                </Tip>
              </div>
            </div>

            {seed.state === "selecting" ? (
              <SeedSearchBar
                select={(value) =>
                  setSeeds((prevSeeds) => {
                    return prevSeeds.map((entry, i) => {
                      if (i === index) {
                        return {
                          state: "selected",
                          type: value as IdlType,
                          generator: { type: "Custom", value: "" },
                        };
                      }
                      return entry;
                    });
                  })
                }
              />
            ) : (
              <SelectedSeed
                index={index}
                seed={seed}
                searchBarProps={{ showSearchOnMount: showSelectedSeedDropdown }}
              />
            )}
          </div>
        ))}
      </div>

      <InstructionInput
        type="publicKey"
        prefix="seed"
        name="program"
        updateInstruction={({ updateGenerator }) => {
          updateGenerator(programId.current);
        }}
        searchBarProps={{ items: getProgramIdItems() }}
        {...programId.current}
      />

      <div className="flex flex-col gap-2xs">
        <Button
          variant="tertiary"
          startIcon={<RiAddLine />}
          onClick={() => {
            setSeeds((prevSeeds) => [...prevSeeds, { state: "selecting" }]);
          }}
        >
          Add Seed
        </Button>

        <Button variant="primary" onClick={generate}>
          Generate
        </Button>
      </div>
    </div>
  );
};

type SeedSearchBarProps = {
  select: (value: string) => void;
};

const SeedSearchBar: FC<React.PropsWithChildren<SeedSearchBarProps>> = ({
  select,
}) => {
  const [value, setValue] = useState("");
  return (
    <SearchBar
      value={value}
      onChange={(ev) => setValue(ev.target.value)}
      items={[
        "string",
        "publicKey",
        "bytes",
        { label: "uint", items: ["u8", "u16", "u32", "u64", "u128"] },
        { label: "int", items: ["i8", "i16", "i32", "i64", "i128"] },
      ]}
      onSearch={({ item }) => select(item.label)}
      showSearchOnMount
      placeholder="Select seed"
    />
  );
};

type SelectedSeedProps = {
  seed: SeedType;
  index: number;
  searchBarProps: Partial<SearchBarProps>;
};

const SelectedSeed: FC<React.PropsWithChildren<SelectedSeedProps>> = ({
  seed,
  index,
  searchBarProps,
}) => (
  <div>
    <InstructionInput
      prefix="seed"
      name={index.toString()}
      updateInstruction={({ updateGenerator }) => updateGenerator(seed)}
      searchBarProps={searchBarProps}
      noLabel
      {...seed}
    />
  </div>
);

const getProgramIdItems = (): NonNullable<SearchBarProps["items"]> => [
  { label: "Custom", value: { current: true } },
  ...PgProgramInteraction.getPrograms().map((program, i) => ({
    label: i === 0 ? "Current program" : program.name,
    value: program.programId,
  })),
];

export default FromSeed;
