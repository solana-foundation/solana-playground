---
weight: 0.6
test: a count of new UI files in folders being retired
---

New UI goes into the current module structure, never into a folder the code is moving out of, because each such file is one more to move later.

Fails: a new component file added to a retired `components/` folder while new UI lives in feature modules.
Passes: the component added to the feature module that owns its data.
Fix: Move the new UI file into the module of the current structure that owns its data.
