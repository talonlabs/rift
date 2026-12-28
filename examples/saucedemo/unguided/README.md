# Sauce Demo hosted read-only pilot assets

Non-secret pilot assets for RIFT's first hosted third-party read-only
unguided exploration pilot on the Sauce Demo (Swag Labs) public demo
`https://www.saucedemo.com/`. These are pilot assets, not framework code.

Installed into a fresh COPY of `examples/saucedemo/project` under
`<local-path>/pilots/` (never run against the canonical example directory):

- `product.view_flow.yaml` -> `scenarios/` (scenario overlay: reuse
  `identity.login`, gap `product.view`, pending `product.viewed` spec)
- `product.view.yaml` -> `capabilities/` (gap declaration, no recipe)

Credentials are secret references only (`credentials.username.secret =
saucedemo-username`, `credentials.password.secret = saucedemo-password`).
Provide values in the shell environment as
`RIFT_SECRET_SAUCEDEMO_USERNAME` / `RIFT_SECRET_SAUCEDEMO_PASSWORD`; never
write values into the project. The provider is configured only through
`rift configure` with `RIFT_SECRET_STEP5_PROVIDER_KEY` from the shell env.

Record and evidence:
`docs/acceptance/saucedemo-unguided-pilot-record.md`. No candidate was
produced (fail-closed ambiguous-target pause); the record is a pending-review
failure finding. No Stage B confirmation/verify is part of this overlay.

`product.view_flow.yaml` declares human-authored `adapter_native` CSS
class selectors (`.inventory_details_name`, `.inventory_details_price`)
for `product.viewed` evidence extraction. runner-web reads those
selectors only when they match exactly one element. Model-proposed
`adapter_native` exploration actions remain rejected.

Policy note (deterministic post-run check): the pilot policy's
`read_terms: ["View details"]` positively classifies a resolved
`role=button` named `View details for Sauce Labs Backpack` as `L-READ`
(signal `project-declared read term "View details" on resolved target`).
`read_roles` only lists `link`/`tab`; the allow comes from `read_terms`.
This check used no provider/browser and does not change the run finding
(exploration paused before any policy decision).
