/**
 * What the stock brought and cost, in the base currency; the part of a `WITH` that reports build on.
 * It binds `:tenantId` and `:base`, and ends in two tables:
 *
 * - `stock_moves`: every sale and loss, with the month it happened in and what the goods had cost.
 * - `stock_lines`: every live lot, with what became of it and what nobody paid for yet.
 *
 * A sale counts from the first payment on its order. Shares of one amount are cut from its running
 * total, so they always add up to it: a lot that is all gone cost exactly what it cost.
 */
export const STOCK = `
  order_goods AS (
    SELECT l.id, l.order_id, l.stock_lot_id, l.position, o.status, o.currency, x.quantity,
      round(l.price_amount * x.quantity) AS amount
    FROM order_lines l
    JOIN orders o ON o.id = l.order_id
    CROSS JOIN LATERAL (
      SELECT l.quantity - coalesce(sum(r.quantity), 0) AS quantity
      FROM order_returns r WHERE r.order_line_id = l.id AND r.archived_at IS NULL
    ) x
    WHERE l.tenant_id = :tenantId AND x.quantity > 0
  ),
  order_money AS (
    SELECT order_id,
      min(paid_on) FILTER (WHERE kind = 'payment') AS sold_on,
      sum(CASE kind WHEN 'refund' THEN -invoice_amount ELSE invoice_amount END) AS settled,
      sum(CASE kind WHEN 'refund' THEN -base_amount ELSE base_amount END) AS kept,
      sum(base_amount) FILTER (WHERE kind = 'payment')
        / sum(invoice_amount) FILTER (WHERE kind = 'payment') AS rate,
      bool_and(base_currency = :base) AS rated
    FROM payments
    WHERE tenant_id = :tenantId AND order_id IS NOT NULL AND voided_at IS NULL
    GROUP BY order_id
  ),
  order_values AS (
    -- In another currency: the money that was really kept, and the rest at the rates of the payments.
    SELECT g.order_id, m.sold_on, sum(g.amount) AS total,
      CASE WHEN g.currency = :base THEN sum(g.amount)
           WHEN m.rated THEN round(m.kept + (sum(g.amount) - m.settled) * m.rate) END AS revenue,
      CASE WHEN g.currency = :base THEN m.settled WHEN m.rated THEN m.kept END AS kept
    FROM order_goods g
    JOIN order_money m ON m.order_id = g.order_id
    WHERE g.status IN ('partial', 'paid')
    GROUP BY g.order_id, g.currency, m.order_id, m.sold_on, m.settled, m.kept, m.rate, m.rated
  ),
  order_shares AS (
    SELECT g.id, g.stock_lot_id, g.quantity, g.amount, v.sold_on, v.total, v.revenue,
      -- What was paid beyond the total is still to be given back.
      least(v.kept, v.revenue) AS collected,
      sum(g.amount) OVER (PARTITION BY g.order_id ORDER BY g.position) AS upto
    FROM order_goods g JOIN order_values v ON v.order_id = g.order_id
  ),
  raw_moves AS (
    SELECT stock_lot_id, id, 'sold' AS kind, quantity, to_char(sold_on, 'YYYY-MM') AS month,
      round(revenue * upto / nullif(total, 0))
        - round(revenue * (upto - amount) / nullif(total, 0)) AS revenue,
      round(collected * upto / nullif(total, 0))
        - round(collected * (upto - amount) / nullif(total, 0)) AS collected
    FROM order_shares
    UNION ALL
    SELECT stock_lot_id, id, 'lost', quantity,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM'), 0, 0
    FROM stock_losses
    WHERE tenant_id = :tenantId AND archived_at IS NULL
  ),
  stock_costs AS (
    SELECT s.id, s.ticket_leg_id, s.product_id, s.unit, s.quantity, s.created_at,
      CASE WHEN s.cost_currency = :base THEN round(s.cost_amount * s.quantity)
           WHEN s.cost_base_currency = :base THEN s.cost_base_amount::numeric END AS cost
    FROM stock_lots s
    WHERE s.tenant_id = :tenantId AND s.archived_at IS NULL
  ),
  stock_moves AS (
    SELECT x.stock_lot_id, x.kind, x.quantity, x.month, x.revenue, x.collected, x.ticket_leg_id,
      round(x.lot_cost * x.upto / x.lot_quantity)
        - round(x.lot_cost * (x.upto - x.quantity) / x.lot_quantity) AS cost
    FROM (
      SELECT m.*, c.ticket_leg_id, c.cost AS lot_cost, c.quantity AS lot_quantity,
        sum(m.quantity) OVER (PARTITION BY m.stock_lot_id ORDER BY m.kind, m.id) AS upto
      FROM raw_moves m JOIN stock_costs c ON c.id = m.stock_lot_id
    ) x
  ),
  stock_lines AS (
    SELECT c.id, c.ticket_leg_id, c.product_id, c.unit, c.quantity, c.created_at,
      coalesce(m.sold, 0) AS sold,
      coalesce(m.lost, 0) AS lost,
      coalesce(u.unpaid, 0) AS unpaid,
      c.quantity - coalesce(m.sold, 0) - coalesce(m.lost, 0) AS open,
      coalesce(m.revenue, 0) AS revenue,
      coalesce(m.collected, 0) AS collected,
      coalesce(m.sold_cost, 0) AS sold_cost,
      coalesce(m.lost_cost, 0) AS lost_cost,
      coalesce(c.cost - coalesce(m.sold_cost, 0) - coalesce(m.lost_cost, 0), 0) AS open_cost,
      (c.cost IS NULL OR coalesce(m.unrated, false)) AS unrated
    FROM stock_costs c
    LEFT JOIN (
      SELECT stock_lot_id,
        sum(quantity) FILTER (WHERE kind = 'sold') AS sold,
        sum(quantity) FILTER (WHERE kind = 'lost') AS lost,
        sum(revenue) AS revenue, sum(collected) AS collected,
        sum(cost) FILTER (WHERE kind = 'sold') AS sold_cost,
        sum(cost) FILTER (WHERE kind = 'lost') AS lost_cost,
        bool_or(revenue IS NULL) AS unrated
      FROM stock_moves GROUP BY stock_lot_id
    ) m ON m.stock_lot_id = c.id
    LEFT JOIN (
      SELECT stock_lot_id, sum(quantity) AS unpaid
      FROM order_goods WHERE status = 'unpaid' GROUP BY stock_lot_id
    ) u ON u.stock_lot_id = c.id
  )
`;
