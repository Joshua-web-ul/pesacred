// controllers/loanController.js
const { pool }          = require('../config/database');
const { AppError }      = require('../middleware/validate');
const { evaluateUser, isUserBlocked } = require('../services/fraudService');
const { sendLoanApprovedEmail } = require('../services/emailService');
const { log }           = require('../utils/auditLogger');
require('dotenv').config();

const FEE_PCT      = parseFloat(process.env.PROCESSING_FEE_PERCENT || 5) / 100;
const INTEREST_PCT = parseFloat(process.env.INTEREST_RATE_PERCENT  || 5) / 100;
const MIN_AMOUNT   = parseFloat(process.env.MIN_LOAN_AMOUNT || 100);
const MAX_AMOUNT   = parseFloat(process.env.MAX_LOAN_AMOUNT || 50000);
const MAX_TERM     = parseInt(process.env.MAX_LOAN_TERM_DAYS || 30);

// ── Helper: calculate loan figures ────────────────────────
function calcLoan(principal, termDays) {
  const processingFee  = Math.round(principal * FEE_PCT);
  const interestAmount = Math.round(principal * INTEREST_PCT);
  const totalRepayment = principal + interestAmount;
  const amountDisbursed = principal - processingFee;
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + termDays);
  return { processingFee, interestAmount, totalRepayment, amountDisbursed, dueDate };
}

// GET /api/loans/preview?amount=&term=
async function previewLoan(req, res, next) {
  try {
    const principal = parseFloat(req.query.amount);
    const termDays  = parseInt(req.query.term);

    if (!principal || principal < MIN_AMOUNT || principal > MAX_AMOUNT)
      throw new AppError(`Loan amount must be between KES ${MIN_AMOUNT} and KES ${MAX_AMOUNT}.`);
    if (!termDays || termDays < 1 || termDays > MAX_TERM)
      throw new AppError(`Loan term must be between 1 and ${MAX_TERM} days.`);

    const calc = calcLoan(principal, termDays);
    res.json({ success: true, data: { principal, termDays, ...calc } });
  } catch (err) { next(err); }
}

// POST /api/loans/apply
async function applyLoan(req, res, next) {
  const conn = await pool.getConnection();
  try {
    const { amount, term_days } = req.body;
    const userId = req.user.id;

    // Eligibility checks
    const user = req.user;
    if (user.status === 'pending_kyc')
      throw new AppError('Please complete KYC verification before applying for a loan.', 403);

    const principal = parseFloat(amount);
    const termDays  = parseInt(term_days);

    if (principal < MIN_AMOUNT || principal > MAX_AMOUNT)
      throw new AppError(`Amount must be between KES ${MIN_AMOUNT.toLocaleString()} and KES ${MAX_AMOUNT.toLocaleString()}.`);
    if (principal > parseFloat(user.loan_limit))
      throw new AppError(`Amount exceeds your current loan limit of KES ${user.loan_limit.toLocaleString()}.`);
    if (termDays < 1 || termDays > MAX_TERM)
      throw new AppError(`Term must be between 1 and ${MAX_TERM} days.`);

    // Block if already has active loan
    const [activeLoans] = await conn.query(
      `SELECT id FROM loans WHERE user_id = ? AND status IN ('active','approved','pending_approval','pending_fee')`,
      [userId]
    );
    if (activeLoans.length)
      throw new AppError('You already have an active loan. Please repay it before applying for a new one.', 409);

    // Fraud check
    const ip          = req.ip || req.headers['x-forwarded-for'];
    const fingerprint = req.headers['x-device-fingerprint'] || null;
    const fraudResult = await evaluateUser(userId, ip, fingerprint);
    if (fraudResult.flagged)
      throw new AppError('Your account has been flagged for review. Contact support.', 403);

    // Create loan
    const calc = calcLoan(principal, termDays);
    await conn.beginTransaction();

    const [result] = await conn.query(
      `INSERT INTO loans
         (user_id, principal, processing_fee, interest_amount, total_repayment, amount_disbursed, term_days, due_date, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_fee')`,
      [userId, principal, calc.processingFee, calc.interestAmount, calc.totalRepayment, calc.amountDisbursed, termDays, calc.dueDate]
    );
    const loanId = result.insertId;

    // Fetch generated loan_ref
    const [loan] = await conn.query('SELECT loan_ref FROM loans WHERE id = ?', [loanId]);

    // Notification
    await conn.query(
      `INSERT INTO notifications (user_id, title, message, type)
       VALUES (?, 'Loan Application Received', ?, 'loan')`,
      [userId, `Your application for KES ${principal.toLocaleString()} has been received. Please pay the processing fee to proceed.`]
    );

    await log({ actorType: 'user', actorId: userId, action: 'loan_applied', entityType: 'loan', entityId: loanId, newValue: { principal, termDays }, req });
    await conn.commit();

    res.status(201).json({
      success: true,
      message: 'Loan application created. Please pay the processing fee to continue.',
      data: {
        loan_id:          loanId,
        loan_ref:         loan[0].loan_ref,
        principal,
        processing_fee:   calc.processingFee,
        interest_amount:  calc.interestAmount,
        total_repayment:  calc.totalRepayment,
        amount_disbursed: calc.amountDisbursed,
        term_days:        termDays,
        due_date:         calc.dueDate,
        status:           'pending_fee',
      },
    });
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
}

// GET /api/loans (user's own loans)
async function getUserLoans(req, res, next) {
  try {
    const { status, page = 1, limit = 10 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const userId = req.user.id;

    let where = 'WHERE l.user_id = ?';
    const params = [userId];
    if (status) { where += ' AND l.status = ?'; params.push(status); }

    const [loans] = await pool.query(
      `SELECT l.id, l.loan_ref, l.principal, l.processing_fee, l.total_repayment,
              l.amount_disbursed, l.amount_paid, l.outstanding, l.term_days,
              l.status, l.due_date, l.disbursed_at, l.created_at
       FROM loans l ${where}
       ORDER BY l.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );

    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM loans l ${where}`,
      params
    );

    res.json({ success: true, data: loans, meta: { total, page: parseInt(page), limit: parseInt(limit) } });
  } catch (err) { next(err); }
}

// GET /api/loans/:id
async function getLoanById(req, res, next) {
  try {
    const [loans] = await pool.query(
      `SELECT l.*, u.full_name, u.email, u.phone
       FROM loans l JOIN users u ON l.user_id = u.id
       WHERE l.id = ? AND l.user_id = ?`,
      [req.params.id, req.user.id]
    );
    if (!loans.length) throw new AppError('Loan not found.', 404);
    res.json({ success: true, data: loans[0] });
  } catch (err) { next(err); }
}

// GET /api/loans/active (user's current active loan)
async function getActiveLoan(req, res, next) {
  try {
    const [loans] = await pool.query(
      `SELECT * FROM loans WHERE user_id = ? AND status IN ('active','approved') LIMIT 1`,
      [req.user.id]
    );
    res.json({ success: true, data: loans[0] || null });
  } catch (err) { next(err); }
}

// ── ADMIN: get all loans ──────────────────────────────────
async function adminGetLoans(req, res, next) {
  try {
    const { status, search, page = 1, limit = 20 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);

    let where = 'WHERE 1=1';
    const params = [];
    if (status) { where += ' AND l.status = ?'; params.push(status); }
    if (search) {
      where += ' AND (l.loan_ref LIKE ? OR u.full_name LIKE ? OR u.email LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const [loans] = await pool.query(
      `SELECT l.id, l.loan_ref, l.principal, l.processing_fee, l.total_repayment,
              l.amount_paid, l.outstanding, l.term_days, l.status, l.due_date,
              l.created_at, l.disbursed_at, u.full_name, u.email, u.phone
       FROM loans l JOIN users u ON l.user_id = u.id
       ${where}
       ORDER BY l.created_at DESC LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );

    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM loans l JOIN users u ON l.user_id = u.id ${where}`,
      params
    );

    res.json({ success: true, data: loans, meta: { total, page: parseInt(page), limit: parseInt(limit) } });
  } catch (err) { next(err); }
}

// PUT /api/admin/loans/:id/approve
async function approveLoan(req, res, next) {
  const conn = await pool.getConnection();
  try {
    const loanId  = req.params.id;
    const adminId = req.admin.id;

    const [loans] = await conn.query('SELECT * FROM loans WHERE id = ?', [loanId]);
    if (!loans.length) throw new AppError('Loan not found.', 404);

    const loan = loans[0];
    if (loan.status !== 'pending_approval')
      throw new AppError(`Cannot approve loan with status: ${loan.status}`, 400);

    await conn.beginTransaction();

    const disbursedAt = new Date();
    await conn.query(
      `UPDATE loans SET status = 'active', approved_by = ?, disbursed_at = ? WHERE id = ?`,
      [adminId, disbursedAt, loanId]
    );

    // Payment record for disbursement
    const txnRef = 'TXN' + Date.now();
    await conn.query(
      `INSERT INTO payments (txn_ref, loan_id, user_id, type, amount, status, completed_at)
       VALUES (?, ?, ?, 'disbursement', ?, 'completed', NOW())`,
      [txnRef, loanId, loan.user_id, loan.amount_disbursed]
    );

    // Notification
    await conn.query(
      `INSERT INTO notifications (user_id, title, message, type)
       VALUES (?, 'Loan Approved & Disbursed! 🎉', ?, 'loan')`,
      [loan.user_id, `KES ${parseFloat(loan.amount_disbursed).toLocaleString()} has been sent to your M-Pesa. Repayment due on ${loan.due_date}.`]
    );

    // Update referral bonus if first loan
    const [prevLoans] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM loans WHERE user_id = ? AND status = 'active' AND id != ?`,
      [loan.user_id, loanId]
    );
    if (prevLoans[0].cnt === 0) {
      await conn.query(
        `UPDATE referrals SET status = 'earned', earned_at = NOW()
         WHERE referred_id = ? AND status = 'pending'`,
        [loan.user_id]
      );
    }

    await log({ actorType: 'admin', actorId: adminId, action: 'loan_approved', entityType: 'loan', entityId: loanId, req });
    await conn.commit();

    // Send email (non-blocking)
    const [user] = await pool.query('SELECT full_name, email FROM users WHERE id = ?', [loan.user_id]);
    sendLoanApprovedEmail(user[0].email, user[0].full_name, {
      loanRef:         loan.loan_ref,
      principal:       parseFloat(loan.principal),
      amountDisbursed: parseFloat(loan.amount_disbursed),
      totalRepayment:  parseFloat(loan.total_repayment),
      dueDate:         loan.due_date,
    }).catch(console.error);

    res.json({ success: true, message: 'Loan approved and disbursed.' });
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
}

// PUT /api/admin/loans/:id/reject
async function rejectLoan(req, res, next) {
  try {
    const { reason } = req.body;
    const [loans] = await pool.query('SELECT * FROM loans WHERE id = ?', [req.params.id]);
    if (!loans.length) throw new AppError('Loan not found.', 404);

    await pool.query(
      `UPDATE loans SET status = 'rejected', rejection_reason = ? WHERE id = ?`,
      [reason || 'Application not approved.', req.params.id]
    );

    await pool.query(
      `INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, 'loan')`,
      [loans[0].user_id, 'Loan Application Rejected', `Your loan application was not approved. Reason: ${reason || 'See terms and conditions.'}`]
    );

    await log({ actorType: 'admin', actorId: req.admin.id, action: 'loan_rejected', entityType: 'loan', entityId: req.params.id, newValue: { reason }, req });
    res.json({ success: true, message: 'Loan rejected.' });
  } catch (err) { next(err); }
}

module.exports = { previewLoan, applyLoan, getUserLoans, getLoanById, getActiveLoan, adminGetLoans, approveLoan, rejectLoan };
