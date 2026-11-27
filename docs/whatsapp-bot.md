# WhatsApp Chama bot

Configure these environment variables before starting the server:

- `DATABASE_URL` — PostgreSQL connection string.
- `WHATSAPP_VERIFY_TOKEN` — token used to verify the webhook in Meta.
- `WHATSAPP_ACCESS_TOKEN` — WhatsApp Cloud API access token.
- `WHATSAPP_PHONE_NUMBER_ID` — the Cloud API phone number ID.
- `WHATSAPP_API_VERSION` — optional Graph API version; defaults to `v22.0`.
- `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`, and
  `MPESA_PASSKEY` — Safaricom Daraja sandbox credentials.
- `MPESA_CALLBACK_URL` — public callback URL including the secret token path,
  for example `https://<your-host>/mpesa/callback/<token>`.
- `MPESA_CALLBACK_TOKEN` — the secret token used in that callback URL.
- `MPESA_ENV` — optional; the client only supports `sandbox`.

Set the Meta webhook URL to `https://<your-host>/whatsapp/webhook` and
subscribe it to WhatsApp message events. The endpoint handles webhook
verification and replies to incoming text commands.

After the Chama tables exist, apply the invites migration and create an invite:

```sh
node db/run-migration.js 0004-create-invites.sql
node db/run-migration.js 0005-add-mpesa-callback-correlation.sql
node scripts/create-invite.js <chama-id>
```

Send `JOIN <code>` from WhatsApp to join, then `HELP` or `BALANCE` to use the
bot. `CONTRIBUTE` creates a pending row, then sends a sandbox STK push. A
successful M-Pesa callback marks it paid and sends a WhatsApp confirmation.
The callback inbox preserves successful callbacks that arrive before the STK
response has saved its checkout request ID.
