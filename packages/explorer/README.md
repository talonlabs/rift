# @rift/explorer

RFC-0002 exploration: provider contract + OpenAI-compatible adapter,
policy-gated agent-browser ExplorationSession, trace/Evidence Bundle,
budget accounting, compact observation history with duplicate
`(role, name)` markers, assertion-based gap completion, bounded
provider retries, structured-output fallback,
reasoning-effort retry for length-truncated reasoning-only responses,
JSON fence extraction, and the exploration loop driver.

Provider requests default to a 90,000 ms timeout. Set
`RIFT_PROVIDER_TIMEOUT_MS` to an integer from 5,000 to 300,000 to
override that value. After a gateway rejects `json_schema` or
`json_object` with HTTP 400/422, later calls in the same process for
the same endpoint and model reuse the downgraded `response_format`.

Status: Step 3 infrastructure implemented (fake-provider/fake-browser
tested; no real LLM or real Chrome run yet). Produces exploration
draft/gap records only — candidate generation and human confirmation
are Step 4. Explore proposes. Gates dispose. Humans confirm.
Regression never guesses.
