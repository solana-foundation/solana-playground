---
weight: 0.8
test: a count of a domain value outside its owner
---

A domain concept has one module that owns its values and predicates; other code calls those predicates instead of
comparing literals or keeping a copy.

Fails: `` if (plan === "trial") showUpgrade() `` in a settings form, while the plan module keeps its own list of plans.
Passes: `` if (plan.isTrial(current)) showUpgrade() ``, where the plan module alone holds the plan names.
