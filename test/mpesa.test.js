const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMpesaClient } = require('../lib/mpesa');
const { applyCallback, callbackDetails } = require('../routes/mpesa');

describe('M-Pesa sandbox client', () => {
  it('obtains an access token and sends an STK request in KES', async () => {
    const requests = [];
    const client = createMpesaClient({
      env: {
        MPESA_CONSUMER_KEY: 'consumer-key',
        MPESA_CONSUMER_SECRET: 'consumer-secret',
        MPESA_SHORTCODE: '174379',
        MPESA_PASSKEY: 'passkey',
        MPESA_CALLBACK_URL: 'https://example.test/mpesa/callback/token',
        MPESA_ENV: 'sandbox',
      },
      now: () => Date.UTC(2026, 0, 1),
      http: {
        async get(url, options) {
          requests.push({ method: 'GET', url, options });
          return { data: { access_token: 'sandbox-token', expires_in: 3600 } };
        },
        async post(url, data, options) {
          requests.push({ method: 'POST', url, data, options });
          return {
            data: {
              ResponseCode: '0',
              CheckoutRequestID: 'checkout-1',
            },
          };
        },
      },
    });

    const result = await client.initiateStkPush('+254700000001', 200000, 'contribution-1');

    assert.equal(result.CheckoutRequestID, 'checkout-1');
    assert.match(requests[0].url, /sandbox\.safaricom\.co\.ke\/oauth/);
    assert.equal(requests[1].data.Amount, 2000);
    assert.equal(requests[1].data.PhoneNumber, '254700000001');
    assert.equal(requests[1].options.headers.Authorization, 'Bearer sandbox-token');
    assert.equal(requests[1].data.Timestamp, '20260101030000');
  });

  it('rejects production mode before making an STK request', async () => {
    const client = createMpesaClient({
      env: {
        MPESA_ENV: 'production',
      },
      http: {
        async get() { throw new Error('network should not be called'); },
        async post() { throw new Error('network should not be called'); },
      },
    });

    await assert.rejects(
      client.initiateStkPush('+254700000001', 200000, 'contribution-1'),
      /restricted to the sandbox/
    );
  });

  it('rejects amounts that cannot be represented as whole KES', async () => {
    const client = createMpesaClient({
      env: { MPESA_ENV: 'sandbox' },
      http: {
        async get() { throw new Error('network should not be called'); },
        async post() { throw new Error('network should not be called'); },
      },
    });

    await assert.rejects(
      client.initiateStkPush('+254700000001', 200050, 'contribution-1'),
      /positive whole number of KES/
    );
  });
});

describe('M-Pesa callback parsing', () => {
  it('extracts the checkout request ID and receipt from a successful callback', () => {
    assert.deepEqual(callbackDetails({
      Body: {
        stkCallback: {
          ResultCode: 0,
          CheckoutRequestID: 'checkout-1',
          CallbackMetadata: {
            Item: [{ Name: 'MpesaReceiptNumber', Value: 'receipt-1' }],
          },
        },
      },
    }), {
      checkoutRequestId: 'checkout-1',
      receipt: 'receipt-1',
    });
  });

  it('marks a matched pending contribution paid and returns its member phone', async () => {
    const queries = [];
    const database = {
      async connect() {
        return {
          async query(sql, params = []) {
            queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
            if (sql === 'BEGIN' || sql === 'COMMIT') return { rowCount: null, rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes('FROM contributions c')) {
              return {
                rows: [{ id: 'contribution-1', status: 'pending', phone: '+254700000001' }],
              };
            }
            if (sql.includes("SET status = 'paid'")) {
              return { rowCount: 1, rows: [{ id: 'contribution-1' }] };
            }
            throw new Error(`Unexpected query: ${sql}`);
          },
          release() {},
        };
      },
    };

    assert.equal(
      await applyCallback(
        { checkoutRequestId: 'checkout-1', receipt: 'receipt-1' },
        database
      ),
      '+254700000001'
    );
    const update = queries.find(({ sql }) => sql.includes("SET status = 'paid'"));
    assert.match(update.sql, /paid_at = NOW\(\)/);
    assert.deepEqual(update.params, ['contribution-1', 'receipt-1']);
  });
});
