---
weight: 0.6
test: a count of domain values in the lowest layer
---

The lowest layer, which every other layer may import, holds no value or rule of the product's domain.

Fails: a generic date helper in the lowest layer that also knows a trial plan lasts 14 days.
Passes: the date helper takes the length as an argument, and the plan module passes 14.
