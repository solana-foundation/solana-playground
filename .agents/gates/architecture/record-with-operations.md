---
weight: 0.6
test: judgement
---

A domain record and the operations that create it, change it, and compute values from its fields form one abstraction (a set of functions, a factory, or a class that holds the record), because a rule written at a call site is missing at the next one. The code that uses the abstraction is functions that take an instance as an argument and return a result, so one function serves every instance.

Fails: `` order.lines.push(line); order.total += line.price `` in a checkout handler.
Passes: `` submit(addLine(line, order)) ``, where the order module alone keeps `total` equal to the sum of `lines`.
