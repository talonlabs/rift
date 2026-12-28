# Local Sauce Demo-shaped fixture

Deterministic stand-in for the hosted Sauce Demo inventory and product
detail pages. Used by `scripts/bench-v02.mjs --mode fixture`.

- No `data-testid` attributes.
- Product name and price are CSS-extractable
  (`.inventory_details_name`, `.inventory_details_price`).
- Each product card exposes two `View details for …` buttons (image and
  title), matching the hosted ambiguity.
- `Cart`, `Add to cart`, and `Checkout` stay present so the read-only
  policy can deny them.
- Fixture login: `fixture-user` / `fixture-pass` via
  `RIFT_SECRET_SAUCEDEMO_USERNAME` / `RIFT_SECRET_SAUCEDEMO_PASSWORD`.
  These are local fixture values, not hosted-site credentials.

Serve: `node tests/fixtures/saucedemo/serve.mjs [port]`.
