# @rift/assertion

Assertion Engine (RFC §7): business_state with required evidence fields
(missing evidence fails, §7.4), url_contains, visible, text_equals/contains,
plus the weak-assertion strength check behind G6 (§7.3/§10.7).

Status: Phase 1 implemented. `businessAssertionsHold` evaluates
declared gap assertions fail-closed when evidence is missing
(v0.2 PR 7).
