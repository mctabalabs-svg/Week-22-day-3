ALTER TABLE contributions
  ADD COLUMN IF NOT EXISTS mpesa_checkout_request_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS contributions_mpesa_checkout_request_id_key
  ON contributions (mpesa_checkout_request_id)
  WHERE mpesa_checkout_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS mpesa_callback_inbox (
  checkout_request_id TEXT PRIMARY KEY,
  mpesa_reference TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
