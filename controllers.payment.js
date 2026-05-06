// controllers/paymentController.js
const { pool }     = require('../config/database');
const { AppError } = require('../middleware/validate');
const mpesa        = require('../services/mpesaService');
const { log }      = require('../utils/auditLogger');

// ── POST /api/payments/processing-fee  ───────────────────
// Initiate STK push for the upfront processing fee
async function initiateProcessingFee(req, res, next) {
  const conn = await pool.getConnection();
  try {
    const { loan_id, phone } = req.body;
    const userId = req.user.id;

    // Validate loan belongs to user and is pending_fee
    const [loans] = await conn.query(
      'SELECT * FROM loans WHERE id = ? AND user_id = ? AND status = ?',
      [loan_id, userId, 'pending_fee']
    );
    if (!loans.length) throw new AppError('Loan not found or fee already paid.', 404);

    const loan    = loans[0];
    const amount  = parseFloat(loan.processing_fee);
    const txnRef  = 'TXN' + Date.now() + Math.floor(Math.random() * 1000);

    // Insert pending payment record
    await conn.query(
      `INSERT INTO payments (txn_ref, loan_id, user_id, type, amount, phone_number, status)
       VALUES (?, ?, ?, 'processing_fee', ?, ?, 'pending')`,
      [txnRef, loan_id, userId, amount, phone]
    );

    // Initiate STK push
    const stkResult = await mpesa.stkPush({
      phone,
      amount,
      accountRef: loan.loan_ref,
      description: 'Loan Fee',
    });

    // Save checkout ID to payment record
    await conn.query(
      'UPDATE payments SET mpesa_checkout_id = ?, status = ? WHERE txn_ref = ?',
      [stkResult.checkoutRequestId, 'processing', txnRef]
    );

    await log({ actorType: 'user', actorId: userId, action: 'stk_push_initiated', entityType: 'payment', newValue: { txnRef, amount }, req });

    res.json({
      success: true,
      message: 'STK Push sent to your phone. Enter your M-Pesa PIN to complete.',
      data: {
        txn_ref:            txnRef,
        checkout_request_id: stkResult.checkoutRequestId,
        amount,
        phone,
      },
    });
  } catch (err) { next(err); }
  finally { conn.release(); }
}

// ── POST /api/payments/mpesa/callback  ───────────────────
// Safaricom calls this URL after STK push completes
async function mpesaCallback(req, res) {
  const conn = await pool.getConnection();
  try {
    const parsed = mpesa.parseCallback(req.body);

    // Find payment by checkoutRequestId
    const [payments] = await conn.query(
      'SELECT * FROM payments WHERE mpesa_checkout_id = ?',
      [parsed.checkoutRequestId]
    );

    if (!payments.length) {
      console.warn('Callback: payment not found for checkout', parsed.checkoutRequestId);
      return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
    }

    const payment = payments[0];
    await conn.beginTransaction();

    if (parsed.success) {
      // Mark payment completed
      await conn.query(
        `UPDATE payments
         SET status = 'completed', mpesa_receipt_no = ?, completed_at = NOW()
         WHERE id = ?`,
        [parsed.mpesaReceiptNo, payment.id]
      );

      // Update loan status based on payment type
      if (payment.type === 'processing_fee') {
        await conn.query(
          `UPDATE loans SET status = 'pending_approval' WHERE id = ?`,
          [payment.loan_id]
        );
        // Notify user
        await conn.query(
          `INSERT INTO notifications (user_id, title, message, type)
           VALUES (?, 'Processing Fee Paid ✅', ?, 'payment')`,
          [payment.user_id, `Processing fee of KES ${parseFloat(payment.amount).toLocaleString()} received (Ref: ${parsed.mpesaReceiptNo}). Your loan is under review.`]
        );

      } else if (payment.type === 'repayment') {
        // Update loan amount_paid and outstanding
        const [loans] = await conn.query('SELECT * FROM loans WHERE id = ?', [payment.loan_id]);
        if (loans.length) {
          const loan       = loans[0];
          const newPaid    = parseFloat(loan.amount_paid) + parseFloat(payment.amount);
          const newOutstanding = Math.max(0, parseFloat(loan.total_repayment) - newPaid);
          const newStatus  = newOutstanding <= 0 ? 'completed' : 'active';

          await conn.query(
            `UPDATE loans SET amount_paid = ?, outstanding = ?, status = ? WHERE id = ?`,
            [newPaid, newOutstanding, newStatus, payment.loan_id]
          );

          await conn.query(
            `INSERT INTO repayments (loan_id, user_id, amount, method, mpesa_ref, status, paid_at)
             VALUES (?, ?, ?, 'mpesa', ?, 'completed', NOW())`,
            [payment.loan_id, payment.user_id, payment.amount, parsed.mpesaReceiptNo]
          );

          await conn.query(
            `INSERT INTO notifications (user_id, title, message, type)
             VALUES (?, ?, ?, 'payment')`,
            [payment.user_id,
             newStatus === 'completed' ? 'Loan Fully Repaid! 🎉' : 'Repayment Received ✅',
             `KES ${parseFloat(payment.amount).toLocaleString()} received. ${newStatus === 'completed' ? 'Your loan is fully paid!' : `Outstanding: KES ${newOutstanding.toLocaleString()}`}`
            ]
          );
        }
      }

      await log({ actorType: 'system', action: 'mpesa_payment_success', entityType: 'payment', entityId: payment.id, newValue: parsed });

    } else {
      // Payment failed
      await conn.query(
        `UPDATE payments SET status = 'failed', failure_reason = ? WHERE id = ?`,
        [parsed.resultDesc, payment.id]
      );

      await conn.query(
        `INSERT INTO notifications (user_id, title, message, type)
         VALUES (?, 'Payment Failed ❌', ?, 'payment')`,
        [payment.user_id, `Payment of KES ${parseFloat(payment.amount).toLocaleString()} failed. ${parsed.resultDesc}. Please try again.`]
      );
    }

    await conn.commit();
    res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err) {
    await conn.rollback();
    console.error('M-Pesa callback error:', err.message);
    res.json({ ResultCode: 0, ResultDesc: 'Accepted' }); // Always 200 to Safaricom
  } finally {
    conn.release();
  }
}

// ── GET /api/payments/status/:txnRef  ────────────────────
async function getPaymentStatus(req, res, next) {
  try {
    const [payments] = await pool.query(
      'SELECT txn_ref, type, amount, status, mpesa_receipt_no, completed_at, failure_reason FROM payments WHERE txn_ref = ? AND user_id = ?',
      [req.params.txnRef, req.user.id]
    );
    if (!payments.length) throw new AppError('Payment not found.', 404);
    res.json({ success: true, data: payments[0] });
  } catch (err) { next(err); }
}

// ── POST /api/payments/repay  ────────────────────────────
async function initiateRepayment(req, res, next) {
  const conn = await pool.getConnection();
  try {
    const { loan_id, amount, phone } = req.body;
    const userId = req.user.id;

    const [loans] = await conn.query(
      'SELECT * FROM loans WHERE id = ? AND user_id = ? AND status = ?',
      [loan_id, userId, 'active']
    );
    if (!loans.length) throw new AppError('Active loan not found.', 404);

    const loan       = loans[0];
    const repayAmt   = parseFloat(amount);
    const outstanding = parseFloat(loan.outstanding);

    if (repayAmt <= 0 || repayAmt > outstanding)
      throw new AppError(`Amount must be between KES 1 and KES ${outstanding.toLocaleString()}.`);

    const txnRef = 'TXN' + Date.now() + Math.floor(Math.random() * 1000);

    await conn.query(
      `INSERT INTO payments (txn_ref, loan_id, user_id, type, amount, phone_number, status)
       VALUES (?, ?, ?, 'repayment', ?, ?, 'pending')`,
      [txnRef, loan_id, userId, repayAmt, phone]
    );

    const stkResult = await mpesa.stkPush({
      phone,
      amount: repayAmt,
      accountRef: loan.loan_ref,
      description: 'Loan Repay',
    });

    await conn.query(
      'UPDATE payments SET mpesa_checkout_id = ?, status = ? WHERE txn_ref = ?',
      [stkResult.checkoutRequestId, 'processing', txnRef]
    );

    await log({ actorType: 'user', actorId: userId, action: 'repayment_initiated', entityType: 'loan', entityId: loan_id, newValue: { amount: repayAmt }, req });

    res.json({
      success: true,
      message: 'STK Push sent. Enter your M-Pesa PIN to complete repayment.',
      data: { txn_ref: txnRef, checkout_request_id: stkResult.checkoutRequestId, amount: repayAmt },
    });
  } catch (err) { next(err); }
  finally { conn.release(); }
}

// ── GET /api/payments/history  ───────────────────────────
async function getPaymentHistory(req, res, next) {
  try {
    const { page = 1, limit = 20 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const [payments] = await pool.query(
      `SELECT p.txn_ref, p.type, p.amount, p.status, p.mpesa_receipt_no,
              p.initiated_at, p.completed_at, l.loan_ref
       FROM payments p
       LEFT JOIN loans l ON p.loan_id = l.id
       WHERE p.user_id = ?
       ORDER BY p.initiated_at DESC
       LIMIT ? OFFSET ?`,
      [req.user.id, parseInt(limit), offset]
    );
    res.json({ success: true, data: payments });
  } catch (err) { next(err); }
}

// ── ADMIN: all transactions ───────────────────────────────
async function adminGetTransactions(req, res, next) {
  try {
    const { type, status, search, page = 1, limit = 20 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    let where = 'WHERE 1=1';
    const params = [];
    if (type)   { where += ' AND p.type = ?';   params.push(type); }
    if (status) { where += ' AND p.status = ?'; params.push(status); }
    if (search) {
      where += ' AND (p.txn_ref LIKE ? OR p.mpesa_receipt_no LIKE ? OR u.full_name LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const [rows] = await pool.query(
      `SELECT p.id, p.txn_ref, p.type, p.amount, p.status, p.mpesa_receipt_no,
              p.initiated_at, p.completed_at, p.failure_reason,
              u.full_name, u.email, u.phone, l.loan_ref
       FROM payments p
       JOIN users u ON p.user_id = u.id
       LEFT JOIN loans l ON p.loan_id = l.id
       ${where}
       ORDER BY p.initiated_at DESC LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );
    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM payments p JOIN users u ON p.user_id = u.id ${where}`, params
    );
    res.json({ success: true, data: rows, meta: { total, page: parseInt(page), limit: parseInt(limit) } });
  } catch (err) { next(err); }
}

module.exports = { initiateProcessingFee, mpesaCallback, getPaymentStatus, initiateRepayment, getPaymentHistory, adminGetTransactions };
