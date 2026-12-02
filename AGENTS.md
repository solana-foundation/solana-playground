# Agent rules

## Review

| Reviewer | Run when |
| --- | --- |
| `gates-review` | always, except on paths under `server/` and `wasm/`, and on `chore(upstream): sync` PRs |

## Blast radius

| Paths | Tier | Reason |
| --- | --- | --- |
| `.agents/gates/**` | L | merge policy |

Modules: `client-v2/src/{app,widgets,features,entities,shared}/*`, `client-v2/api`, `server`, `wasm`.
Spread: more than 3 modules is at least M.

## Project tracking

Read [the project-tracking spec](openspec/changes/project-tracking/specs/project-tracking/spec.md) before you file,
relabel, or move an issue of Solana Playground in Linear, or create a milestone or a label there. The area labels
are in the project's document titled "Labels" in Linear.
