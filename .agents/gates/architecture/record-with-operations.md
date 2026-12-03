---
weight: 0.6
test: judgement
---

A domain record and the operations that create it, change it, and compute values from its fields form one abstraction (a set of functions, a factory, or a class that holds the record), because a rule written at a call site is missing at the next one. The code that uses the abstraction is functions that take an instance as an argument and return a result, so one function serves every instance.

Fails: a checkout handler that pushes a line into `order.lines`, adds the line's price to `order.total`, and keeps the order in a module variable that the submit handler reads.
Passes: `submit(addLine(line, order))`, where the order module defines `addLine`, which returns an order whose total matches its lines.
