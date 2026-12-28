# Business preconditions (v0.2 PR 4)

Policy already authorizes planned writes by action kind, accessible
name, role, and container. It does not check the entity's business
state. Series 7 and 10 opened the wrong order; Series 10 then
executed a refund write on an ineligible completed order.

## Trusted rules

Scenarios may declare optional `business_rules`. Each rule has:

- `condition`: the only field shown to the unguided proposer
- `applies_to`: trusted match on action kind, accessible name, role
- `conditions`: field predicates such as `equals` / `one_of`
- `extract`: `test_id`, `scope_semantic`, or human-declared
  `adapter_native` CSS

Hidden planned writes, extract locators, containers, and runtime
browser refs stay out of the unguided prompt. The current-turn
exploration context includes `{ id, condition }` only.

## Enforcement

After policy ALLOW and before write authorization is consumed, the
session extracts live evidence and evaluates the matching rules.
Missing evidence fails closed with `PRECONDITION_FAILED`. The write
is not executed.

Candidate generation persists the applicable preconditions on the
recipe step. The compiler copies them onto the execution plan.
Verify and zero-LLM regression evaluate the same rule before acting.

## Decoy benchmark

`examples/demo-shop-decoy-v2/` is the corrected benchmark: the
eligible order is paid and awaiting shipment; other orders are
completed, cancelled, or unpaid. Shuffled variants place the
eligible order first, middle, or last. The legacy
`examples/demo-shop-decoy/` fixture is unchanged as a compatibility
case.
