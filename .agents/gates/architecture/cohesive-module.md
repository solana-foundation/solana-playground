---
weight: 0.6
test: components of the module's internal import graph
---

A module's parts serve one purpose; parts that never use each other are two modules.

Fails: a billing module whose invoice files and whose avatar upload files never import each other, joined only by its
entry file.
Passes: the avatar upload moves to a module of its own, and every billing file reaches the others through imports.
Fix: Split the module where its groups part, or move the stray group to the module that uses it.
