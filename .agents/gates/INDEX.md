<!-- Generated from the gate files beside it by `lint-gates.mjs --write-index <gates dir>`; do not edit. It carries every gate to a reviewer that takes one file per rule source. -->

## architecture/cohesive-module

weight: 0.6 · test: components of the module's internal import graph · settled by the import-graph check

A module's parts serve one purpose; parts that never use each other are two modules.

Fails: a billing module whose invoice files and whose avatar upload files never import each other, joined only by its
entry file.
Passes: the avatar upload moves to a module of its own, and every billing file reaches the others through imports.
Fix: Split the module where its groups part, or move the stray group to the module that uses it.

## architecture/narrow-coupling

weight: 0.6 · test: dependencies over the limit · settled by the import-graph check

A module depends on few other modules, because a change in any of them can break it.

Fails: a checkout module that imports nine sibling modules.
Passes: the checkout module imports the three modules it needs.
Fix: Move the code that combines the modules up a layer, or merge the modules that always change together.

## architecture/narrow-exports

weight: 0.6 · test: entry exports no caller imports · settled by the import-graph check

A module's entry file exports only what code outside the module imports, because each export is a name the module
must keep stable once a caller imports it.

Fails: a checkout module whose entry file exports twelve helpers that only its own files call.
Passes: the checkout module's entry file exports the one component its page renders.
Fix: Drop the export from the entry file, and keep the symbol where the module's own files use it.

## architecture/one-owner-per-concept

weight: 0.8 · test: a count of a domain value outside its owner · left to gates-review, partly settled by yarn lint (layers/owned-literal)

A domain concept has one module that owns its values and predicates; other code calls those predicates instead of
comparing literals or keeping a copy.

Fails: `` if (plan === "trial") showUpgrade() `` in a settings form, while the plan module keeps its own list of plans.
Passes: `` if (plan.isTrial(current)) showUpgrade() ``, where the plan module alone holds the plan names.

## architecture/record-with-operations

weight: 0.6 · test: judgement · left to gates-review

A domain record and the operations that create it, change it, and compute values from its fields form one abstraction (a set of functions, a factory, or a class that holds the record), because a rule written at a call site is missing at the next one. Code that uses the abstraction is functions that take an instance and return a result, so one function serves every instance.

Fails: `` order.lines.push(line); order.total += line.price `` in a checkout handler.
Passes: `` submit(addLine(line, order)) ``, where the order module alone keeps `total` equal to the sum of `lines`.

## architecture/shared-has-no-domain

weight: 0.6 · test: a count of domain values in the lowest layer · left to gates-review, partly settled by yarn lint (layers/owned-literal)

The lowest layer, which every other layer may import, holds no value or rule of the product's domain.

Fails: a generic date helper in the lowest layer that also knows a trial plan lasts 14 days.
Passes: the date helper takes the length as an argument, and the plan module passes 14.

## architecture/ui-in-current-structure

weight: 0.6 · test: a count of new UI files in folders being retired · settled by the import-graph check

New UI goes into the current module structure, never into a folder the code is moving out of, because each such file is one more to move later.

Fails: a new component file added to a retired `components/` folder while new UI lives in feature modules.
Passes: the component added to the feature module that owns its data.
Fix: Move the new UI file into the module of the current structure that owns its data.

## specs/scenario-has-test

weight: 0.8 · test: a count of scenarios no test cites and no checked-by-hand mark covers · settled by the scenario-coverage check

Every scenario of a specification is checked by an automated test that names it, or is marked as checked by hand with a linked reason, because a scenario nothing checks is a claim nobody verifies.

Fails: `` #### Scenario: A saved theme survives a reload `` with no test titled with it and no checked-by-hand mark.
Passes: a test titled with the scenario's capability and name, whose steps are the scenario's clauses.
Fix: Add a test titled with the scenario's capability and name, or mark the scenario as checked by hand with one register
entry that links an issue or pull request and says why no test can check it. Remove a register entry that names no
hand-checked scenario, and keep one entry per scenario.

## specs/test-names-one-scenario

weight: 0.8 · test: a count of scenario names two scenarios share, and of tests titled with a capability and a scenario name no scenario has · settled by the scenario-coverage check

A test titled with a scenario names exactly one scenario, because a name two scenarios share lets one test count for both, and a test that names no scenario checks a claim no specification makes.

Fails: two `` #### Scenario: The wallet survives a reload `` headings in one capability's specification, which one test titled with the name covers at once.
Passes: a test titled with a capability and a scenario name that one scenario of that capability holds.
Fix: Rename one of two scenarios that share a name. Retitle a test that names no scenario with the scenario it checks,
or drop its capability prefix.

## specs/testable-scenario

weight: 0.8 · test: judgement · left to gates-review

A spec scenario states a result an automated test can observe. A `(manual)` scenario has an entry in the repository's register of manual reasons, linking an issue or pull request that says why no automated test can check it; "hard to test" is no reason.

Fails: `` #### Scenario: The theme survives a reload (manual) `` with the reason "a reload is slow to set up in a test", which a browser test does in one call.
Passes: `` #### Scenario: A hosted reviewer comments on a pull request (manual) `` with the reason "the reviewer runs only on the code host, outside any test runner the repository holds".

## tests/mock-what-cannot-load

weight: 0.6 · test: judgement · left to gates-review

A test imports the real module and replaces only what cannot load in the test runner or what the test controls. It never rebuilds a module from a selection of its parts, because an export the code under test starts using is then undefined in the test.

Fails: the test replaces the module `lib` with an object holding only `Store`, copied from the real `lib/store`, so `Panel` reads `undefined` once it imports `lib`'s `formatDate`.
Passes: the test imports the real `lib`, stubs only the build-time global that `lib` reads at load, and makes `Store.save` reject inside the test.

## writing/copies-owned-facts

weight: 0.8 · test: judgement · left to gates-review

A text names the place that owns a fact, such as a constant, a config key, or a spec, and never copies the fact: no count of a set, no list of its members, no default, limit, or version the code holds.

Fails: `` `yarn install` needs the three real packages: `core`, `cli`, and `lsp`. ``
Passes: `` `yarn install` needs every package `REAL_PACKAGES` names. ``

## writing/restates-code

weight: 0.8 · test: judgement · left to gates-review

A text never describes what the code it names already states; it gives only the non-obvious why.

Fails: `` `parseConfig` reads the file, splits it into lines, and returns a map of keys to values. ``
Passes: `` `parseConfig` accepts duplicate keys because the deploy tool appends overrides at the end. ``
