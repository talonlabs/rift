# Sauce Demo read-only example

RIFT project for the Sauce Demo (Swag Labs) public demo and the local
Sauce Demo-shaped fixture under `tests/fixtures/saucedemo/`.

- Deterministic login recipe: `identity.login.web`.
- Read-only exploration policy with `read_terms: ["View details"]`.
- Hard-deny list covers cart, checkout, and purchase actions.
- Product name is the stable non-price anchor; `$29.99` is evidence only.
- CSS extraction reads `.inventory_details_name` and
  `.inventory_details_price`.

`rift validate examples/saucedemo/project` must pass. Credentials are
secret references only. Hosted runs use
`RIFT_SECRET_SAUCEDEMO_USERNAME` / `RIFT_SECRET_SAUCEDEMO_PASSWORD`.
Fixture runs use the local fixture values documented in
`tests/fixtures/saucedemo/README.md`.
