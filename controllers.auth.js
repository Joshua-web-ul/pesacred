// controllers/authController.js
const bcrypt        = require('bcryptjs');
const { pool }      = require('../config/database');
const { sendOTPEmail } = require('../services/emailService');
const { signUserToken, signAdminToken } = require('../middleware/auth');
const { AppError }  = require('../middleware/validate');
const { log }       = require('../utils/auditLogger');
require('dotenv').config();

function generateOTP(length = 6) {
  return Math.floor(10 ** (length - 1) + Math.random() * 9 * 10 ** (length - 1)).toString();
}
function generateReferralCode(name) {
  const base = name.replace(/\s/g, '').toUpperCase().slice(0, 6);
  const rand  = Math.floor(1000 + Math.random() * 9000);
  return `${base}${rand}`;
}

// POST /api/auth/send-otp
async function sendOTP(req, res, next) {
  try {
    const { email, purpose = 'login' } = req.body;
    const [existing] = await pool.query('SELECT id, status FROM users WHERE email = ?', [email]);

    if (purpose === 'register' && existing.length)
      throw new AppError('Account already exists. Please log in.', 409);
    if (purpose === 'login' && !existing.length)
      throw new AppError('No account found. Please register first.', 404);
    if (existing.length && existing[0].status === 'suspended')
      throw new AppError('Account suspended. Contact support.', 403);

    await pool.query(
      'UPDATE otp_tokens SET used = TRUE WHERE email = ? AND purpose = ? AND used = FALSE',
      [email, purpose]
    );

    const otp       = generateOTP(parseInt(process.env.OTP_LENGTH) || 6);
    const expiresAt = new Date(Date.now() + (parseInt(process.env.OTP_EXPIRY_MINUTES) || 5) * 60000);
    await pool.query('INSERT INTO otp_tokens (email, token, purpose, expires_at) VALUES (?, ?, ?, ?)',
      [email, otp, purpose, expiresAt]);

    await sendOTPEmail(email, otp, purpose);
    await log({ actorType: 'system', action: 'otp_sent', newValue: { email, purpose }, req });

    res.json({
      success: true,
      message: `Verification code sent to ${email}`,
      ...(process.env.NODE_ENV === 'development' && { dev_otp: otp }),
    });
  } catch (err) { next(err); }
}

// POST /api/auth/verify-otp
async function verifyOTP(req, res, next) {
  try {
    const { email, otp, purpose = 'login', full_name, referred_by_code } = req.body;

    const [tokens] = await pool.query(
      `SELECT id FROM otp_tokens
       WHERE email = ? AND token = ? AND purpose = ? AND used = FALSE AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [email, otp, purpose]
    );
    if (!tokens.length) throw new AppError('Invalid or expired code. Please request a new one.', 400);

    await pool.query('UPDATE otp_tokens SET used = TRUE WHERE id = ?', [tokens[0].id]);

    let user;

    if (purpose === 'register') {
      let referrerId = null;
      if (referred_by_code) {
        const [ref] = await pool.query('SELECT id FROM users WHERE referral_code = ?', [referred_by_code]);
        if (ref.length) referrerId = ref[0].id;
      }
      const referralCode = generateReferralCode(full_name || email.split('@')[0]);
      const [result] = await pool.query(
        `INSERT INTO users (full_name, email, email_verified, status, referral_code, referred_by)
         VALUES (?, ?, TRUE, 'pending_kyc', ?, ?)`,
        [full_name || email.split('@')[0], email, referralCode, referrerId]
      );
      const uid = result.insertId;
      await pool.query('INSERT INTO fraud_scores (user_id) VALUES (?)', [uid]);
      if (referrerId) {
        await pool.query('INSERT INTO referrals (referrer_id, referred_id) VALUES (?, ?)', [referrerId, uid]);
      }
      const [nu] = await pool.query(
        'SELECT id, uuid, full_name, email, phone, status, email_verified, credit_score, loan_limit, referral_code FROM users WHERE id = ?',
        [uid]
      );
      user = nu[0];
      await log({ actorType: 'user', actorId: uid, action: 'user_registered', entityType: 'user', entityId: uid, req });
      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type) VALUES (?, ?, ?, 'system')`,
        [uid, 'Welcome to PesaCred! 🎉', 'Your account is ready. Complete KYC to unlock your loan limit.']
      );
    } else {
      const [rows] = await pool.query(
        'SELECT id, uuid, full_name, email, phone, status, email_verified, credit_score, loan_limit, referral_code FROM users WHERE email = ?',
        [email]
      );
      if (!rows.length) throw new AppError('Account not found.', 404);
      user = rows[0];
      await pool.query('UPDATE users SET email_verified = TRUE, last_login = NOW(), login_attempts = 0 WHERE id = ?', [user.id]);
      await log({ actorType: 'user', actorId: user.id, action: 'user_login', entityType: 'user', entityId: user.id, req });
    }

    const token = signUserToken(user);
    res.json({
      success: true,
      message: purpose === 'register' ? 'Account created!' : 'Login successful!',
      token,
      user: {
        id: user.uuid, full_name: user.full_name, email: user.email,
        phone: user.phone, status: user.status,
        credit_score: user.credit_score, loan_limit: parseFloat(user.loan_limit),
        referral_code: user.referral_code,
      },
    });
  } catch (err) { next(err); }
}

// POST /api/auth/admin/login
async function adminLogin(req, res, next) {
  try {
    const { email, password } = req.body;
    const [rows] = await pool.query(
      'SELECT id, full_name, email, password_hash, role, status FROM admin_users WHERE email = ?', [email]
    );
    if (!rows.length) throw new AppError('Invalid credentials.', 401);
    const admin = rows[0];
    if (admin.status !== 'active') throw new AppError('Admin account inactive.', 403);
    const valid = await bcrypt.compare(password, admin.password_hash);
    if (!valid) throw new AppError('Invalid credentials.', 401);
    await pool.query('UPDATE admin_users SET last_login = NOW() WHERE id = ?', [admin.id]);
    await log({ actorType: 'admin', actorId: admin.id, action: 'admin_login', req });
    const token = signAdminToken(admin);
    res.json({ success: true, token, admin: { id: admin.id, full_name: admin.full_name, email: admin.email, role: admin.role } });
  } catch (err) { next(err); }
}

async function getMe(req, res) {
  const u = req.user;
  res.json({ success: true, user: { id: u.uuid, full_name: u.full_name, email: u.email, phone: u.phone, status: u.status, credit_score: u.credit_score, loan_limit: parseFloat(u.loan_limit) } });
}

module.exports = { sendOTP, verifyOTP, adminLogin, getMe };
