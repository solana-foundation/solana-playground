---
weight: 0.6
test: judgement
---

A test imports the real module and replaces only what cannot load in the test runner or what the test controls. It never rebuilds a module from a selection of its parts, because an export the code under test starts using is then undefined in the test.

Fails: the test replaces the module `lib` with an object holding only `Store`, copied from the real `lib/store`, so `Panel` reads `undefined` once it imports `lib`'s `formatDate`.
Passes: the test imports the real `lib`, stubs only the build-time global that `lib` reads at load, and makes `Store.save` reject inside the test.
