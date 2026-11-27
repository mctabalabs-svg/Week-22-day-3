const axios = require('axios');

const BASE_URL = 'https://sandbox.safaricom.co.ke';

function createMpesaClient({ http = axios, env = process.env, now = Date.now } = {}) {
  let cachedToken;
  let tokenExpiresAt = 0;

  function required(name) {
    const value = env[name];
    if (!value) throw new Error(`${name} must be configured.`);
    return value;
  }

  async function getAccessToken() {
    if (cachedToken && now() < tokenExpiresAt) return cachedToken;

    const credentials = Buffer.from(
      `${required('MPESA_CONSUMER_KEY')}:${required('MPESA_CONSUMER_SECRET')}`
    ).toString('base64');
    const response = await http.get(
      `${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
      { headers: { Authorization: `Basic ${credentials}` } }
    );
    if (!response.data?.access_token) {
      throw new Error('M-Pesa OAuth response did not contain an access token.');
    }

    cachedToken = response.data.access_token;
    tokenExpiresAt = now() + Number(response.data.expires_in || 3600) * 1000 - 30_000;
    return cachedToken;
  }

  async function initiateStkPush(phone, amountCents, contributionId) {
    if (env.MPESA_ENV && env.MPESA_ENV !== 'sandbox') {
      throw new Error('This M-Pesa client is restricted to the sandbox.');
    }
    const amount = Number(amountCents) / 100;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new Error('M-Pesa STK amount must be a positive whole number of KES.');
    }

    const shortcode = required('MPESA_SHORTCODE');
    const passkey = required('MPESA_PASSKEY');
    const timeParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(now()))
      .filter((part) => part.type !== 'literal')
      .map(({ type, value }) => [type, value]));
    const timestamp = `${timeParts.year}${timeParts.month}${timeParts.day}`
      + `${timeParts.hour}${timeParts.minute}${timeParts.second}`;
    const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
    const phoneNumber = String(phone).replace(/\D/g, '');
    if (!/^254\d{9}$/.test(phoneNumber)) {
      throw new Error('M-Pesa STK requires a valid Kenyan mobile number.');
    }

    const response = await http.post(
      `${BASE_URL}/mpesa/stkpush/v1/processrequest`,
      {
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: amount,
        PartyA: phoneNumber,
        PartyB: shortcode,
        PhoneNumber: phoneNumber,
        CallBackURL: required('MPESA_CALLBACK_URL'),
        AccountReference: `CHAMA${String(contributionId).replace(/-/g, '').slice(0, 7)}`,
        TransactionDesc: 'Chama contribution',
      },
      { headers: { Authorization: `Bearer ${await getAccessToken()}` } }
    );

    if (response.data?.ResponseCode !== '0') {
      throw new Error(response.data?.CustomerMessage || 'M-Pesa rejected the STK request.');
    }
    return response.data;
  }

  return { getAccessToken, initiateStkPush };
}

module.exports = createMpesaClient();
module.exports.createMpesaClient = createMpesaClient;
