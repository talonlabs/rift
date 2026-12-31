# Catalog checkout fixture

Local multi-card shop used by `scripts/demo-real-web.mjs`.

- No `data-testid` attributes.
- Each product card repeats the `Add to cart` button; the product title
  is the stable `scope_semantic` anchor. Prices are evidence only.
- Flow: login → add a named product → cart → checkout form → Finish →
  `Thank you for your order!`.
- Fixture login: `checkout-user` / `checkout-pass` via
  `RIFT_SECRET_CATALOG_USERNAME` / `RIFT_SECRET_CATALOG_PASSWORD`.
- Checkout form values: `RIFT_SECRET_CHECKOUT_FIRST_NAME`,
  `RIFT_SECRET_CHECKOUT_LAST_NAME`, `RIFT_SECRET_CHECKOUT_POSTAL_CODE`.

Serve: `node tests/fixtures/catalog-checkout/serve.mjs [port]`.
