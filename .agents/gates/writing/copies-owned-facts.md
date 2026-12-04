---
weight: 0.8
test: judgement
---

A text names the place that owns a fact, such as a constant, a config key, or a spec, and never copies the fact: no count of a set, no list of its members, no default, limit, or version the code holds.

Fails: `` `yarn install` needs the three real packages: `core`, `cli`, and `lsp`. ``
Passes: `` `yarn install` needs every package `REAL_PACKAGES` names. ``
