---
weight: 0.6
test: entry exports no caller imports
---

A module's entry file exports only what code outside the module imports, because each unused export is one more name
the module must keep stable once a caller starts to import it.

Fails: a checkout module whose entry file exports twelve helpers that only its own files call.
Passes: the checkout module's entry file exports the one component its page renders.
Fix: Drop the export from the entry file, and keep the symbol where the module's own files use it.
