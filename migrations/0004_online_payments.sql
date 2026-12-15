-- Online payments (Mercado Pago Checkout Pro).
-- payment_method: how the buyer chose to pay a web order.
--   'reservation'  reserve and pay at the store / coordinate (previous flow)
--   'mercadopago'  pay online; the order is confirmed only by a verified payment
ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'reservation'
 CHECK(payment_method IN ('reservation','mercadopago'));
ALTER TABLE orders ADD COLUMN payment_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN paid_at TEXT;

-- One row per provider payment, refreshed on every notification. The provider
-- API is the source of truth: rows are written only from data fetched from it.
CREATE TABLE payments (
 id TEXT PRIMARY KEY,
 provider TEXT NOT NULL,
 order_id TEXT NOT NULL REFERENCES orders(id),
 status TEXT NOT NULL,
 status_detail TEXT NOT NULL DEFAULT '',
 amount INTEGER NOT NULL,
 currency TEXT NOT NULL,
 method TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX payments_order ON payments(order_id);
CREATE INDEX orders_payment_pending ON orders(payment_method,status,payment_status);

-- Offer both online payment and reservation by default.
UPDATE settings SET value=json_set(value,'$.paymentMode','both')
 WHERE key='store' AND json_extract(value,'$.paymentMode')='reservation';
