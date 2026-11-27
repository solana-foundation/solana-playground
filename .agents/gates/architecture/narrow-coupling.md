---
weight: 0.6
test: dependencies over the limit, entry exports no caller imports
---

A module depends on few other modules and exposes only what its callers use.

Fails: a checkout module that imports nine sibling modules and exports twelve helpers that only its own files call.
Passes: the checkout module imports the three modules it needs and exports the one component its page renders.
