# Spec Delta

## MODIFIED Requirements

### Requirement: Both IDL versions are read

The client SHALL read an Anchor IDL in the 0.29 shape (top-level `name` and
`version`) and in the shape of spec 0.1.0 that Anchor writes from 0.30 on, 1.x
included (`metadata.spec`, with `address` when the program declares one). A 0.29
IDL SHALL be used exactly as given. A Codama IDL SHALL be read as
`client-v2-program-idl`, "The playground reads three IDL formats", says.
Anything else SHALL be refused with the reason.

#### Scenario: A 0.29 IDL

- **WHEN** the IDL has a top-level `name`, `version` and `instructions`
- **THEN** Interact, the Anchor client and the JS runtime use it unchanged

#### Scenario: A 1.x IDL

- **WHEN** the IDL has `metadata.spec` and `instructions`
- **THEN** Interact lists every instruction under its camelCase name, with its accounts (writable and signer flags,
  optional accounts) and its arguments
