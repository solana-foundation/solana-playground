---
weight: 0.6
test: judgement
---

A test imports the real module and replaces only what cannot load in the test runner or what the test controls. It never rebuilds a module from a selection of its parts, because an export the code under test starts using is then undefined in the test.

Fails: `` vi.mock("../lib", async () => ({ Store: (await vi.importActual("../lib/store")).Store })) `` before `` await import("./Panel") ``.
Passes: `` import { Store } from "@/lib"; `` with the missing build-time global stubbed, then `` vi.spyOn(Store, "save").mockRejectedValue(error) ``.
