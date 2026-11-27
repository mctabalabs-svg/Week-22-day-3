const { timingSafeEqual } = require('node:crypto');
const express = require('express');
const pool = require('../db/pool');
const { sendMessage } = require('../lib/whatsapp');

const router = express.Router();

function authorizedToken(provided, expected) {
  if (!provided || !expected) return false;
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length
    && timingSafeEqual(providedBuffer, expectedBuffer);
}

function callbackDetails(body) {
  const callback = body?.Body?.stkCallback;
  const checkoutRequestId = callback?.CheckoutRequestID;
  if (callback?.ResultCode !== 0 || !checkoutRequestId) return null;

  const metadata = callback.CallbackMetadata?.Item || [];
  const receipt = metadata.find((item) => item.Name === 'MpesaReceiptNumber')?.Value;
  if (!receipt) return null;
  return { checkoutRequestId, receipt };
}

async function applyCallback(details, database = pool) {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',
      [details.checkoutRequestId]
    );

    const match = await client.query(
      `SELECT c.id, c.status, m.phone
       FROM contributions c
       JOIN members m ON m.id = c.member_id
       WHERE c.mpesa_checkout_request_id = $1 OR c.mpesa_reference = $2
       FOR UPDATE OF c`,
      [details.checkoutRequestId, details.receipt]
    );

    let phone = null;
    if (match.rows[0]) {
      const update = await client.query(
        `UPDATE contributions
         SET status = 'paid', paid_at = NOW(), mpesa_reference = $2
         WHERE id = $1 AND status = 'pending'
         RETURNING id`,
        [match.rows[0].id, details.receipt]
      );
      phone = update.rowCount ? match.rows[0].phone : match.rows[0].status === 'paid'
        ? match.rows[0].phone
        : null;
    } else {
      await client.query(
        `INSERT INTO mpesa_callback_inbox (checkout_request_id, mpesa_reference)
         VALUES ($1, $2)
         ON CONFLICT (checkout_request_id) DO UPDATE
         SET mpesa_reference = EXCLUDED.mpesa_reference`,
        [details.checkoutRequestId, details.receipt]
      );
    }

    await client.query('COMMIT');
    return phone;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

router.post('/callback/:token', async (req, res) => {
  if (!authorizedToken(req.params.token, process.env.MPESA_CALLBACK_TOKEN)) {
    return res.sendStatus(403);
  }

  const callback = req.body?.Body?.stkCallback;
  if (!callback) return res.sendStatus(400);
  if (callback.ResultCode !== 0) return res.sendStatus(200);

  const details = callbackDetails(req.body);
  if (!details) return res.sendStatus(400);

  try {
    const phone = await applyCallback(details);
    if (phone) await sendMessage(phone, 'Contribution received. Thank you.');
    return res.sendStatus(200);
  } catch (error) {
    console.error('M-Pesa callback error:', error?.response?.data || error.message || error);
    return res.sendStatus(500);
  }
});

module.exports = router;
module.exports.applyCallback = applyCallback;
module.exports.callbackDetails = callbackDetails;
