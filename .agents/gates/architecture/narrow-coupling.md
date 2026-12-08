---
weight: 0.6
test: dependencies over the limit
---

A module depends on few other modules, because a change in any of them can break it.

Fails: a checkout module that imports nine sibling modules.
Passes: the checkout module imports the three modules it needs.
Fix: Move the code that combines the modules up a layer, or merge the modules that always change together.
