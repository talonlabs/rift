# Catalog checkout real-web demo project

RIFT project for the local multi-card checkout fixture in
`tests/fixtures/catalog-checkout/`.

- Deterministic login recipe: `identity.login.web`.
- Exploration gap: `checkout.complete` (add a named product, complete
  checkout).
- Repeated `Add to cart` buttons are disambiguated by product title,
  never by price and never by clicking the first match.

`rift validate examples/catalog-checkout/project` must pass.
