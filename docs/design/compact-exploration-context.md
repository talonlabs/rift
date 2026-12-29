# Compact exploration context and completion detection (v0.2 PR 7)

Exploration cost grows when every prior DOM or accessibility snapshot
is resent on every turn. Conduit write attempt 2 exhausted its token
budget after the path had already succeeded.

## Compact proposer context

Each exploration turn keeps:

- the human-stated goal
- domain rules and trusted business conditions
- a compact history of actions and results
- only the latest full observation

Earlier snapshots are replaced with short action summaries. Hidden
planned writes, extraction selectors, and runtime browser refs stay
out of the unguided prompt.

## Large-page truncation

When an observation exceeds the node or character cap, the framework
keeps actionable nodes and their surrounding item context first.
Truncation is recorded on the observation and in the exploration
trace.

Interactive nodes that share a normalized `(role, accessible name)`
are annotated with `duplicateRoleNameCount`. Unique nodes stay
unannotated. When observed nodes carry ids, the first-turn proposer
requirements lead with compact node selection
`{"status":"action","gap":"<remainingGaps id>","node":"<observation node id>","kind":"click"|"fill"|...}`.
The verbose full `action` object is a fallback when no observed node
id applies. Duplicate `(role, name)` pages explicitly reinforce
compact `node` selection on the first attempt instead of emitting a
bare `(role, name)` target. Ambiguous locators still fail closed and
never click the first match. Executed-action traces record redacted
pre/post URLs and the internal matched ref for diagnostics; those
runtime refs never enter proposer observations or prompts.

## Assertion-based completion

When the scenario declares extractable business assertions, the
framework evaluates them after each executed action. If every
required assertion for the gap holds, the gap completes without
another model call. The proposer sees only whether the goal is
satisfied.

Missing evidence fails the assertion closed. A model declaring
`done` while the business assertion is false does not complete the
gap and cannot produce a confirmable candidate.

Evidence extraction binds to the step that completes the gap, so an
early navigation step does not try to extract final-page evidence.

Verification remains mandatory. Regression and verification still
make zero LLM calls.
