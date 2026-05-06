// services/mpesaService.js
const axios = require('axios');
require('dotenv').config();

const IS_SANDBOX = process.env.MPESA_ENV !== 'production';
const BASE_URL = IS_SANDBOX
  ? 'https://sandbox.safaricom.co.ke'
  : 'https://api.safaricom.co.ke';

// ── Get OAuth Token ───────────────────────────────────────
async function getAccessToken() {
  const key    = process.env.MPESA_CONSUMER_KEY;
  const secret = process.env.MPESA_CONSUMER_SECRET;
  const auth   = Buffer.from(`${key}:${secret}`).toString('base64');

  const { data } = await axios.get(
    `${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
    { headers: { Authorization: `Basic ${auth}` } }
  );
  return data.access_token;
}

// ── Generate Password ─────────────────────────────────────
function generatePassword() {
  const shortcode = process.env.MPESA_SHORTCODE;
  const passkey   = process.env.MPESA_PASSKEY;
  const timestamp = getTimestamp();
  const raw       = `${shortcode}${passkey}${timestamp}`;
  return {
    password:  Buffer.from(raw).toString('base64'),
    timestamp,
  };
}

function getTimestamp() {
  return new Date()
    .toISOString()
    .replace(/[-T:.Z]/g, '')
    .slice(0, 14);
}

// ── Format Phone ──────────────────────────────────────────
function formatPhone(phone) {
  // Convert 07xx → 2547xx, +254 → 254
  let p = phone.replace(/\s+/g, '').replace(/^\+/, '');
  if (p.startsWith('0')) p = '254' + p.slice(1);
  if (!p.startsWith('254')) p = '254' + p;
  return p;
}

// ── STK Push (Lipa Na M-Pesa Online) ─────────────────────
async function stkPush({ phone, amount, accountRef, description }) {
  const token            = await getAccessToken();
  const { password, timestamp } = generatePassword();
  const shortcode        = process.env.MPESA_SHORTCODE;
  const callbackUrl      = process.env.MPESA_CALLBACK_URL;
  const formattedPhone   = formatPhone(phone);
  const roundedAmount    = Math.ceil(amount); // M-Pesa requires integers

  const payload = {
    BusinessShortCode: shortcode,
    Password:          password,
    Timestamp:         timestamp,
    TransactionType:   'CustomerPayBillOnline',
    Amount:            roundedAmount,
    PartyA:            formattedPhone,
    PartyB:            shortcode,
    PhoneNumber:       formattedPhone,
    CallBackURL:       callbackUrl,
    AccountReference:  accountRef.slice(0, 12), // max 12 chars
    TransactionDesc:   description.slice(0, 13), // max 13 chars
  };

  const { data } = await axios.post(
    `${BASE_URL}/mpesa/stkpush/v1/processrequest`,
    payload,
    {
      headers: {
        Authorization:  `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }
  );

  if (data.ResponseCode !== '0') {
    throw new Error(`STK Push failed: ${data.ResponseDescription}`);
  }

  return {
    checkoutRequestId: data.CheckoutRequestID,
    merchantRequestId: data.MerchantRequestID,
    responseCode:      data.ResponseCode,
    customerMessage:   data.CustomerMessage,
  };
}

// ── Query STK Push Status ─────────────────────────────────
async function querySTKStatus(checkoutRequestId) {
  const token = await getAccessToken();
  const { password, timestamp } = generatePassword();

  const { data } = await axios.post(
    `${BASE_URL}/mpesa/stkpushquery/v1/query`,
    {
      BusinessShortCode: process.env.MPESA_SHORTCODE,
      Password:          password,
      Timestamp:         timestamp,
      CheckoutRequestID: checkoutRequestId,
    },
    {
      headers: {
        Authorization:  `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }
  );

  return data;
}

// ── Parse Callback ────────────────────────────────────────
function parseCallback(body) {
  const result = body?.Body?.stkCallback;
  if (!result) throw new Error('Invalid callback body');

  const success = result.ResultCode === 0;
  let mpesaReceiptNo = null;
  let amount         = null;
  let phoneNumber    = null;

  if (success && result.CallbackMetadata?.Item) {
    for (const item of result.CallbackMetadata.Item) {
      if (item.Name === 'MpesaReceiptNumber') mpesaReceiptNo = item.Value;
      if (item.Name === 'Amount')             amount         = item.Value;
      if (item.Name === 'PhoneNumber')        phoneNumber    = String(item.Value);
    }
  }

  return {
    success,
    checkoutRequestId: result.CheckoutRequestID,
    merchantRequestId: result.MerchantRequestID,
    resultCode:        result.ResultCode,
    resultDesc:        result.ResultDesc,
    mpesaReceiptNo,
    amount,
    phoneNumber,
  };
}

module.exports = { stkPush, querySTKStatus, parseCallback, formatPhone };
