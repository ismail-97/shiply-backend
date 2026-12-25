-- The dashboard counts live shipments that still owe money. Only the unpaid and partly paid rows are
-- indexed: they are few, and the "paid" majority never needs to be found this way.
CREATE INDEX shipments_tenant_open_payment_idx ON shipments (tenant_id, payment_status)
  WHERE archived_at IS NULL AND payment_status <> 'paid';
