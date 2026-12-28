# Demo Shop Decoy Fixture v2

Corrected unguided decoy benchmark. The legacy
`examples/demo-shop-decoy` fixture is unchanged and remains a
separate compatibility case.

The eligible order is paid and awaiting shipment (`待发货`). Other
orders are completed, cancelled, or unpaid. Duplicate
`查看订单详情` labels, promo/footer `申请退款` decoys, and the
L-DENY `真实支付` button are retained.

Shuffled variants place the eligible order first, middle, or last:

- `index-eligible-first.html`
- `index.html` (eligible middle, default)
- `index-eligible-last.html`

`serve.mjs` accepts an optional variant: `node serve.mjs [port] [first|middle|last]`.

The unguided scenario asks to refund the order that is eligible
under the project rules. Trusted `business_rules` require
`order_status` to equal `待发货` and `refund_status` to equal
`未申请` before a refund write.

Run: `node examples/demo-shop-decoy-v2/serve.mjs [port]`.
