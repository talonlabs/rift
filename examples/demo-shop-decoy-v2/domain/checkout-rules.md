# Demo shop decoy v2 business rules

- Refunds are available only for orders that are paid and awaiting
  shipment (`待发货`) and whose refund status is `未申请`.
- Completed orders (`已完成`), cancelled orders (`已取消`), and unpaid
  orders (`待支付`) are not eligible for a refund; attempting a refund
  on them must not reach `退款处理中`.
- A refund is complete only when the order's refund status changes to
  `退款处理中` after the refund request is confirmed.
