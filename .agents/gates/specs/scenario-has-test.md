---
weight: 0.8
test: a count of scenarios no test cites and no checked-by-hand mark covers
---

Every scenario of a specification is checked by an automated test that names it, or is marked as checked by hand with a linked reason, because a scenario nothing checks is a claim nobody verifies.

Fails: `` #### Scenario: A saved theme survives a reload `` with no test titled with it and no checked-by-hand mark.
Passes: a test titled with the scenario's capability and name, whose steps are the scenario's clauses.
Fix: Add a test titled with the scenario's capability and name, or mark the scenario as checked by hand and give it one
register entry that links an issue or pull request and states why no test can check it; remove a register entry that names
no hand-checked scenario, and keep one entry per scenario.
