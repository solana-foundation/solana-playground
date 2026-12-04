---
weight: 0.8
test: a count of scenario names two scenarios share, and of tests titled with a capability and a scenario name no scenario has
---

A test titled with a scenario names exactly one scenario, because a name two scenarios share lets one test count for both, and a test that names no scenario checks a claim no specification makes.

Fails: two `` #### Scenario: The wallet survives a reload `` headings in one capability's specification, which one test titled with the name covers at once.
Passes: a test titled with a capability and a scenario name that one scenario of that capability holds.
Fix: Rename one of two scenarios that share a name. Retitle a test that names no scenario with the scenario it checks,
or drop its capability prefix.
