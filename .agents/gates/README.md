# Gates

A gate is a checkable rule. Its weight is the cost of keeping a violation.

One gate is one file, `<topic>/<name>.md`; its id is the path without `.md`. The file holds YAML frontmatter
with `weight` and `test`, the rule in one or two sentences, optional `Fails:` and `Passes:` example lines, and an
optional `Fix:` line: the change that clears a violation. A gate a script settles needs its `Fix:` line, which the
script's report prints under the gate. `test` is `judgement` or a check that settles the gate: a quoted fragment, a
grep, a count.

| Weight | 0.2 | 0.4 | 0.6 | 0.8 | 1.0 |
| --- | --- | --- | --- | --- | --- |
| Size | XS | S | M | L | XL |
| Breaking it | worth fixing | worth fixing | important | important | blocks the merge |

A worth-fixing violation is fixed in this pull request or in a follow-up pull request. It does not block the merge.

A violation with a concrete production failure is critical at any weight. Violations are never summed.

A gate, its `Fix:` line included, names no path, symbol, script, command, or tool of one repository, so the folder is
portable. A rule that lives in a rule file is not copied here. Gates judge technical quality, not business value.

A 1.0 gate needs a test other than `judgement`, is not waived at the site, and changes only in its own PR.

`INDEX.md` is generated from the gate files, for reviewers that take one file per rule source. Regenerate it with
`node .claude/skills/quality-gates/scripts/lint-gates.mjs --write-index .agents/gates`. The lint fails while it is stale.
