-- A deleted member whose payments must stay on the books keeps an anonymous row, marked here and hidden from lists.
ALTER TABLE members ADD COLUMN deleted_at TEXT;
