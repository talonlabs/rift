# Bounded recovery (v0.2 PR 5)

Exploration may recover from a small set of pre-execution failures
without weakening hard denials.

## Recoverable outcomes

At most two replans per exploration are allowed for:

- pre-execution ambiguity
- missing targets
- stale observation node IDs
- failed business preconditions
- writes outside the planned-write authorization list

The proposer is told only that the action was not executed and why,
in generic terms. Ambiguity feedback lists the observed matching
node IDs and their visible context. Hidden planned writes, hidden
target labels, containers, and runtime refs stay out of the
unguided prompt.

If the model repeats the same rejected action on the same page
state, exploration terminates.

## Terminal on the first occurrence

These outcomes stay terminal and are not replanned:

- L-DENY (cannot be overridden by `--allow-writes`)
- origin violations
- unreadable URLs
- claimed-versus-resolved target mismatch
- authorization-consumption failure

## Read-only restart

After a wrong read-only navigation, exploration may restart once
from the gap's starting state by rerunning deterministic setup.
Abandoned steps stay in the trace and are discarded from the final
candidate. Restart is refused after any write has executed.

## Business postconditions

After an executed action, declared business postconditions are
evaluated against live page evidence. If the application reports a
rejected business operation, exploration stops as
`BUSINESS_REJECTED`. A gap is never marked complete solely because
the model says done.

Clean successes and recovered successes are reported separately.
