## ADDED Requirements

### Requirement: The New project dialog offers the template versions behind the unstable setting

While the setting `experimental.unstable` is on, the dialog SHALL add to each
framework's versions the versions of its templates: Anchor 0.29.0, 0.30.1,
0.31.1, 0.32.3 and 1.2.2, and Native 5.1.0. They SHALL sort with the others,
newest first, the newest chosen. While it is off, the dialog SHALL offer
none of them. A project made from a template version SHALL hold the
template's files in the playground layout, and the template's program
manifest, unchanged, as its root `Cargo.toml`.

#### Scenario: Template versions with the unstable setting on

- **WHEN** a user with `experimental.unstable` on opens the dialog with
  Anchor checked
- **THEN** a "Version" select offers `1.2.2`, the stable Anchor version,
  `0.32.3`, `0.31.1`, `0.30.1` and `0.29.0`, in that order, with `1.2.2`
  chosen
- **AND** with Native picked, the footer reads `Native 5.1.0`

#### Scenario: No template version with the unstable setting off

- **WHEN** a user with `experimental.unstable` off opens the dialog
- **THEN** Anchor shows only the stable Anchor version, and Native shows no
  version

#### Scenario: A project from a template version

- **WHEN** a user makes a project from Anchor `0.30.1` or Native `5.1.0`
- **THEN** the project holds the template's `src/lib.rs` and its tests
- **AND** its root `Cargo.toml` is, byte for byte, the template's program
  manifest
