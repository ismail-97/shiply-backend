import { STOCK } from './stock-query.js';

/**
 * One row per live ticket, in the base currency. Every query over it binds `:tenantId` and `:base`.
 *
 * An invoice in another currency is worth what its own payments say: the confirmed rates on them,
 * weighted by amount, applied to the whole total. Nothing is converted at a rate nobody entered.
 */
export const TRIPS = `
  WITH ${STOCK},
  invoiced AS (
    SELECT i.shipment_id, i.total,
      (SELECT coalesce(sum(g.amount), 0) FROM invoice_lines g
        WHERE g.invoice_id = i.id AND g.kind = 'goods') AS goods,
      CASE WHEN i.currency = :base THEN i.total
           WHEN bool_and(p.base_currency = :base)
           THEN round(i.total::numeric * sum(p.base_amount) / sum(p.invoice_amount))
      END AS revenue,
      CASE WHEN i.currency = :base THEN sum(p.invoice_amount)
           WHEN bool_and(p.base_currency = :base) THEN sum(p.base_amount)
      END AS collected
    FROM invoices i
    JOIN payments p ON p.invoice_id = i.id AND p.voided_at IS NULL
    WHERE i.tenant_id = :tenantId AND i.voided_at IS NULL
    GROUP BY i.id
  ),
  revenue AS (
    SELECT l.ticket_id,
      count(*) AS shipments,
      count(*) FILTER (WHERE v.shipment_id IS NULL) AS awaiting,
      count(*) FILTER (WHERE v.shipment_id IS NOT NULL AND v.revenue IS NULL) AS unrated,
      coalesce(sum(v.revenue), 0) AS revenue,
      coalesce(sum(v.collected), 0) AS collected,
      -- The part of it that is goods bought for these customers. The total is zero when a customer
      -- only pays the costs of the shipment.
      coalesce(sum(round(v.goods * v.revenue / nullif(v.total, 0))), 0) AS goods
    FROM ticket_legs l
    JOIN shipments s ON s.ticket_leg_id = l.id AND s.archived_at IS NULL
    LEFT JOIN invoiced v ON v.shipment_id = s.id
    WHERE l.tenant_id = :tenantId
    GROUP BY l.ticket_id
  ),
  other AS (
    SELECT ticket_id,
      coalesce(sum(CASE WHEN currency = :base THEN amount
                        WHEN base_currency = :base THEN base_amount END), 0) AS amount,
      count(*) FILTER (WHERE currency <> :base AND base_currency <> :base) AS unrated
    FROM costs
    WHERE tenant_id = :tenantId AND archived_at IS NULL AND ticket_id IS NOT NULL
    GROUP BY ticket_id
  ),
  spent AS (
    -- The customer pays these on top of the price: they count as revenue and as a cost, from the
    -- first payment on, at the same amount. So they never change the profit.
    SELECT l.ticket_id,
      coalesce(sum(CASE WHEN c.currency = :base THEN c.amount
                        WHEN c.base_currency = :base THEN c.base_amount END), 0) AS amount,
      count(*) FILTER (WHERE c.currency <> :base AND c.base_currency <> :base) AS unrated
    FROM costs c
    JOIN invoiced v ON v.shipment_id = c.shipment_id
    JOIN shipments s ON s.id = c.shipment_id AND s.archived_at IS NULL
    JOIN ticket_legs l ON l.id = s.ticket_leg_id
    WHERE c.tenant_id = :tenantId AND c.archived_at IS NULL
    GROUP BY l.ticket_id
  ),
  goods AS (
    -- Counted together with the revenue they bring, from the first payment on.
    SELECT l.ticket_id,
      coalesce(sum(CASE WHEN g.cost_currency = :base THEN round(g.cost_amount * g.quantity)
                        WHEN g.cost_base_currency = :base THEN g.cost_base_amount END), 0) AS amount,
      count(*) FILTER (WHERE g.cost_amount IS NULL) AS uncosted,
      count(*) FILTER (WHERE g.cost_currency <> :base AND g.cost_base_currency <> :base) AS unrated
    FROM shipment_goods g
    JOIN invoiced v ON v.shipment_id = g.shipment_id
    JOIN shipments s ON s.id = g.shipment_id AND s.archived_at IS NULL
    JOIN ticket_legs l ON l.id = s.ticket_leg_id
    WHERE g.tenant_id = :tenantId
    GROUP BY l.ticket_id
  ),
  stocked AS (
    SELECT l.ticket_id,
      sum(k.revenue) AS revenue, sum(k.collected) AS collected,
      sum(k.sold_cost) AS sold_cost, sum(k.lost_cost) AS lost_cost,
      sum(k.open_cost) AS open_cost,
      bool_or(k.open > 0) AS open,
      count(*) FILTER (WHERE k.unrated) AS unrated
    FROM stock_lines k JOIN ticket_legs l ON l.id = k.ticket_leg_id
    GROUP BY l.ticket_id
  ),
  journey AS (
    SELECT l.ticket_id,
      min(f.departs_at_local) AS departs_at,
      string_agg(f.origin_city || ' → ' || f.destination_city, ', '
                 ORDER BY f.departs_at_local) AS route
    FROM ticket_legs l
    JOIN flights f ON f.id = l.flight_id
    WHERE l.tenant_id = :tenantId
    GROUP BY l.ticket_id
  ),
  priced AS (
    SELECT t.id AS ticket_id, tr.name AS traveler_name, t.booking_ref,
      j.departs_at, j.route,
      t.cost_amount, t.paid_share_amount,
      CASE WHEN t.cost_currency = :base THEN t.paid_share_amount
           WHEN t.cost_base_currency = :base THEN t.paid_share_base_amount
      END AS share,
      coalesce(r.shipments, 0) AS shipments,
      coalesce(r.awaiting, 0) AS awaiting,
      coalesce(r.revenue, 0) + coalesce(c.amount, 0) + coalesce(k.revenue, 0) AS revenue,
      coalesce(r.collected, 0) + coalesce(k.collected, 0) AS collected,
      coalesce(r.goods, 0) AS goods_revenue,
      coalesce(k.revenue, 0) AS stock_revenue,
      coalesce(k.sold_cost, 0) AS stock_costs,
      coalesce(k.lost_cost, 0) AS stock_losses,
      coalesce(k.open_cost, 0) AS stock_open_cost,
      coalesce(k.open, false) AS stock_open,
      coalesce(o.amount, 0) AS other_costs,
      coalesce(c.amount, 0) AS shipment_costs,
      coalesce(g.amount, 0) AS goods_costs,
      coalesce(g.uncosted, 0) AS uncosted,
      coalesce(r.unrated, 0) + coalesce(o.unrated, 0) + coalesce(c.unrated, 0)
        + coalesce(g.unrated, 0) + coalesce(k.unrated, 0) AS unrated
    FROM tickets t
    JOIN travelers tr ON tr.id = t.traveler_id
    JOIN journey j ON j.ticket_id = t.id
    LEFT JOIN revenue r ON r.ticket_id = t.id
    LEFT JOIN other o ON o.ticket_id = t.id
    LEFT JOIN spent c ON c.ticket_id = t.id
    LEFT JOIN goods g ON g.ticket_id = t.id
    LEFT JOIN stocked k ON k.ticket_id = t.id
    WHERE t.tenant_id = :tenantId AND t.archived_at IS NULL
  ),
  trips AS (
    SELECT *,
      to_char(departs_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
      array_remove(ARRAY[
        CASE WHEN cost_amount IS NULL THEN 'NO_COST'
             WHEN paid_share_amount IS NULL THEN 'NO_SHARE' END,
        CASE WHEN unrated > 0 OR (paid_share_amount IS NOT NULL AND share IS NULL)
             THEN 'NO_RATE' END,
        CASE WHEN uncosted > 0 THEN 'NO_GOODS_COST' END
      ], NULL) AS missing
    FROM priced
  )
`;
