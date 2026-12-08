# Spec Delta

## MODIFIED Requirements

### Requirement: A domain value stays in its owner

`yarn lint` SHALL fail, through `layers/owned-literal`, on a production file under `client-v2/src/` or `client-v2/api/`
outside `src/entities/cluster/` that spells one of the monikers in `MONIKERS` of
`src/entities/cluster/model/clusters.ts` as a string literal, as a template without expressions, or as JSX text, with
a message that names `entities/cluster` as the owner. Test files and a string inside the `if (import.meta.vitest)`
block SHALL NOT count. A string in the block's `else` branch SHALL count. The files
`client-v2/cluster-name-baseline.json` lists SHALL be exempt. `scripts/eslint-layers.test.mjs` SHALL fail on a listed
file that no longer spells a cluster name or no longer exists. The `layout.shrinkOnly` of `quality.config.json` SHALL
name `client-v2/cluster-name-baseline.json`. `yarn gates:check --base <ref>` SHALL fail on a listed file that the list
at `<ref>` lacks.

#### Scenario: A cluster name outside its owner

- **WHEN** a production file under `src/` or `api/` outside `src/entities/cluster/` holds the string `"devnet"`
- **THEN** fails `yarn lint` with an error naming `entities/cluster`

#### Scenario: A cluster name in a legacy root

- **WHEN** a file under `src/utils/` holds the string `"devnet"`
- **THEN** fails `yarn lint` with an error naming `entities/cluster`

#### Scenario: A cluster name inside its owner

- **WHEN** a file under `src/entities/cluster/` holds the string `"devnet"`
- **THEN** reports no `layers/owned-literal` error

#### Scenario: A cluster name in a test file

- **WHEN** a test file outside `src/entities/cluster/` holds the string `"devnet"`
- **THEN** reports no `layers/owned-literal` error

#### Scenario: A cluster name only in an in-source test block

- **WHEN** a file outside the owner holds the string `"devnet"` only inside its `if (import.meta.vitest)` block
- **THEN** reports no `layers/owned-literal` error

#### Scenario: A cluster name in the else branch of an in-source test block

- **WHEN** a file outside the owner holds the string `"devnet"` in the `else` branch of its `if (import.meta.vitest)`
  block
- **THEN** fails `yarn lint` with an error naming `entities/cluster`

#### Scenario: A listed file that no longer spells a cluster name

- **WHEN** a file on the rule's baseline list holds no cluster name
- **THEN** fails `scripts/eslint-layers.test.mjs`, naming the file

#### Scenario: A listed file that no longer exists

- **WHEN** the rule's baseline list names a file that does not exist
- **THEN** fails `scripts/eslint-layers.test.mjs`, naming the file
