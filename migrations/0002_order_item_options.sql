-- Existing installations: add the selected package option to each order item.
ALTER TABLE order_items ADD COLUMN option_id TEXT;
