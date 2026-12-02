-- Private digital files that are downloadable after order fulfillment.
ALTER TABLE products ADD COLUMN delivery_files_json TEXT NOT NULL DEFAULT '[]';
