---
weight: 0.8
test: judgement
---

A spec scenario states a result an automated test can observe. A `(manual)` scenario has an entry in the repository's register of manual reasons, linking an issue or pull request that says why no automated test can check it; "hard to test" is no reason.

Fails: `` #### Scenario: The theme survives a reload (manual) `` with the reason "a reload is slow to set up in a test", which a browser test does in one call.
Passes: `` #### Scenario: A hosted reviewer comments on a pull request (manual) `` with the reason "the reviewer runs only on the code host, outside any test runner the repository holds".
