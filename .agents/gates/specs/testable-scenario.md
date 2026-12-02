---
weight: 0.8
test: judgement
---

A spec scenario states a result an automated test can observe. A `(manual)` scenario has a line in `.claude/skills/quality-spec-coverage/manual.txt` whose linked issue or pull request says why no automated test can check it; "hard to test" is no reason.

Fails: `` #### Scenario: The theme survives a reload (manual) `` with the reason "a reload is slow to set up in a test", which Playwright reloads in one call.
Passes: `` #### Scenario: Greptile reviews a pull request (manual) `` with the reason "Greptile runs only on GitHub, outside any test runner the repository holds".
