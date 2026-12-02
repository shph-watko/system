-- Track the payment deadline for every order.
ALTER TABLE orders ADD COLUMN expires_at TEXT;
