// controllers/userController.js
const { pool }     = require('../config/database');
const { AppError } = require('../middleware/validate');
const { log }      = require('../utils/auditLogger');

// ── GET /api/users/profile ────────────────────────────────
async function getProfile(req, res, next) {
  try {
    const [rows] = await pool.query(
      `SELECT u.id, u.uuid, u.full_name, u.email, u.phone, u.status,
              u.credit_score, u.loan_limit, u.referral_code, u.created_at,
              k.status AS kyc_status,
              (SELECT COUNT(*) FROM loans WHERE user_id = u.id) AS total_loans,
              (SELECT COUNT(*) FROM loans WHERE user_id = u.id AND status = 'completed') AS completed_loans,
              (SELECT COALESCE(SUM(principal),0) FROM loans WHERE user_id = u.id) AS total_borrowed,
              (SELECT COUNT(*) FROM referrals WHERE referrer_id = u.id AND status = 'earned') AS successful_referrals,
              (SELECT COALESCE(SUM(bonus_amount),0) FROM referrals WHERE referrer_id = u.id AND status IN ('earned','paid')) AS referral_earnings
       FROM users u
       LEFT JOIN kyc_records k ON k.user_id = u.id
       WHERE u.id = ?`,
      [req.user.id]
    );
    if (!rows.length) throw new AppError('User not found.', 404);
    res.json({ success: true, data: rows[0] });
  } catch (err) { next(err); }
}

// ── PUT /api/users/profile ────────────────────────────────
async function updateProfile(req, res, next) {
  try {
    const { full_name, phone } = req.body;
    const userId = req.user.id;

    const [old] = await pool.query('SELECT full_name, phone FROM users WHERE id = ?', [userId]);
    await pool.query(
      'UPDATE users SET full_name = ?, phone = ? WHERE id = ?',
      [full_name || old[0].full_name, phone || old[0].phone, userId]
    );

    await log({ actorType: 'user', actorId: userId, action: 'profile_updated', entityType: 'user', entityId: userId, oldValue: old[0], newValue: { full_name, phone }, req });
    res.json({ success: true, message: 'Profile updated.' });
  } catch (err) { next(err); }
}

// ── POST /api/users/kyc ───────────────────────────────────
async function submitKYC(req, res, next) {
  try {
    const { id_type, id_number, date_of_birth, id_front_url, id_back_url, selfie_url } = req.body;
    const userId = req.user.id;

    const [existing] = await pool.query('SELECT id, status FROM kyc_records WHERE user_id = ?', [userId]);
    if (existing.length && existing[0].status === 'verified')
      throw new AppError('KYC already verified.', 409);

    if (existing.length) {
      await pool.query(
        `UPDATE kyc_records SET id_type=?, id_number=?, date_of_birth=?, id_front_url=?, id_back_url=?, selfie_url=?, status='pending', submitted_at=NOW()
         WHERE user_id=?`,
        [id_type, id_number, date_of_birth, id_front_url, id_back_url, selfie_url, userId]
      );
    } else {
      await pool.query(
        `INSERT INTO kyc_records (user_id, id_type, id_number, date_of_birth, id_front_url, id_back_url, selfie_url)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [userId, id_type, id_number, date_of_birth, id_front_url, id_back_url, selfie_url]
      );
    }

    await log({ actorType: 'user', actorId: userId, action: 'kyc_submitted', entityType: 'kyc', req });
    res.json({ success: true, message: 'KYC submitted for review. Verification takes 1–2 hours.' });
  } catch (err) { next(err); }
}

// ── GET /api/users/kyc ────────────────────────────────────
async function getKYC(req, res, next) {
  try {
    const [rows] = await pool.query('SELECT * FROM kyc_records WHERE user_id = ?', [req.user.id]);
    res.json({ success: true, data: rows[0] || null });
  } catch (err) { next(err); }
}

// ── GET /api/users/notifications ─────────────────────────
async function getNotifications(req, res, next) {
  try {
    const { page = 1, limit = 20 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const [rows] = await pool.query(
      `SELECT id, title, message, type, read_at, created_at FROM notifications
       WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [req.user.id, parseInt(limit), offset]
    );
    const [[{ unread }]] = await pool.query(
      'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND read_at IS NULL',
      [req.user.id]
    );
    res.json({ success: true, data: rows, unread });
  } catch (err) { next(err); }
}

// ── PUT /api/users/notifications/read ────────────────────
async function markNotificationsRead(req, res, next) {
  try {
    await pool.query(
      'UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL',
      [req.user.id]
    );
    res.json({ success: true, message: 'Notifications marked as read.' });
  } catch (err) { next(err); }
}

// ── GET /api/users/referrals ──────────────────────────────
async function getReferrals(req, res, next) {
  try {
    const userId = req.user.id;
    const [user] = await pool.query('SELECT referral_code FROM users WHERE id = ?', [userId]);

    const [referrals] = await pool.query(
      `SELECT r.id, r.status, r.bonus_amount, r.earned_at, r.created_at,
              u.full_name, u.phone
       FROM referrals r JOIN users u ON r.referred_id = u.id
       WHERE r.referrer_id = ? ORDER BY r.created_at DESC`,
      [userId]
    );

    const [[stats]] = await pool.query(
      `SELECT
         COUNT(*) AS total_referrals,
         SUM(status = 'earned' OR status = 'paid') AS successful_referrals,
         SUM(status = 'pending') AS pending_referrals,
         COALESCE(SUM(CASE WHEN status IN ('earned','paid') THEN bonus_amount ELSE 0 END),0) AS total_earned
       FROM referrals WHERE referrer_id = ?`,
      [userId]
    );

    res.json({ success: true, data: { referral_code: user[0].referral_code, stats, referrals } });
  } catch (err) { next(err); }
}

// ── ADMIN: get all users ──────────────────────────────────
async function adminGetUsers(req, res, next) {
  try {
    const { status, search, page = 1, limit = 20 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    let where = 'WHERE 1=1';
    const params = [];
    if (status) { where += ' AND u.status = ?'; params.push(status); }
    if (search) {
      where += ' AND (u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const [rows] = await pool.query(
      `SELECT u.id, u.uuid, u.full_name, u.email, u.phone, u.status,
              u.credit_score, u.loan_limit, u.created_at, u.last_login,
              k.status AS kyc_status,
              (SELECT COUNT(*) FROM loans WHERE user_id = u.id) AS total_loans,
              fs.score AS fraud_score, fs.risk_level, fs.flagged
       FROM users u
       LEFT JOIN kyc_records k ON k.user_id = u.id
       LEFT JOIN fraud_scores fs ON fs.user_id = u.id
       ${where}
       ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );
    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM users u ${where}`, params
    );
    res.json({ success: true, data: rows, meta: { total, page: parseInt(page), limit: parseInt(limit) } });
  } catch (err) { next(err); }
}

// ── ADMIN: suspend/activate user ──────────────────────────
async function adminUpdateUserStatus(req, res, next) {
  try {
    const { status, reason } = req.body;
    if (!['active','suspended'].includes(status)) throw new AppError('Invalid status.');

    const [users] = await pool.query('SELECT id, full_name, status FROM users WHERE id = ?', [req.params.id]);
    if (!users.length) throw new AppError('User not found.', 404);

    await pool.query('UPDATE users SET status = ? WHERE id = ?', [status, req.params.id]);

    await log({
      actorType: 'admin', actorId: req.admin.id,
      action: `user_${status}`, entityType: 'user', entityId: req.params.id,
      oldValue: { status: users[0].status }, newValue: { status, reason }, req
    });

    res.json({ success: true, message: `User ${status === 'suspended' ? 'suspended' : 'activated'}.` });
  } catch (err) { next(err); }
}

// ── ADMIN: approve KYC ────────────────────────────────────
async function adminApproveKYC(req, res, next) {
  try {
    const { action, reason } = req.body; // action: 'approve' | 'reject'
    const userId = req.params.userId;

    if (action === 'approve') {
      await pool.query(
        `UPDATE kyc_records SET status = 'verified', verified_at = NOW(), verified_by = ? WHERE user_id = ?`,
        [req.admin.id, userId]
      );
      await pool.query(
        `UPDATE users SET status = 'active', loan_limit = 25000 WHERE id = ? AND status = 'pending_kyc'`,
        [userId]
      );
      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type) VALUES (?, 'KYC Verified ✅', 'Your identity has been verified. You can now apply for loans up to KES 25,000.', 'system')`,
        [userId]
      );
    } else {
      await pool.query(
        `UPDATE kyc_records SET status = 'rejected', rejection_reason = ? WHERE user_id = ?`,
        [reason || 'Documents unclear. Please resubmit.', userId]
      );
      await pool.query(
        `INSERT INTO notifications (user_id, title, message, type) VALUES (?, 'KYC Rejected', ?, 'system')`,
        [userId, `KYC verification failed. Reason: ${reason || 'Documents unclear'}. Please resubmit.`]
      );
    }

    await log({ actorType: 'admin', actorId: req.admin.id, action: `kyc_${action}d`, entityType: 'user', entityId: userId, req });
    res.json({ success: true, message: `KYC ${action}d successfully.` });
  } catch (err) { next(err); }
}

// ── ADMIN: dashboard stats ────────────────────────────────
async function adminGetStats(req, res, next) {
  try {
    const [[stats]] = await pool.query('SELECT * FROM vw_dashboard_stats');
    const [recentLoans] = await pool.query(
      `SELECT l.loan_ref, l.principal, l.status, l.created_at, u.full_name
       FROM loans l JOIN users u ON l.user_id = u.id
       ORDER BY l.created_at DESC LIMIT 5`
    );
    const [fraudFlags] = await pool.query(
      `SELECT u.full_name, u.email, fs.score, fs.risk_level, fs.flagged_at
       FROM fraud_scores fs JOIN users u ON fs.user_id = u.id
       WHERE fs.flagged = TRUE ORDER BY fs.score DESC LIMIT 5`
    );
    res.json({ success: true, data: { stats, recentLoans, fraudFlags } });
  } catch (err) { next(err); }
}

// ── ADMIN: audit logs ─────────────────────────────────────
async function adminGetAuditLogs(req, res, next) {
  try {
    const { actor_type, action, page = 1, limit = 50 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    let where = 'WHERE 1=1';
    const params = [];
    if (actor_type) { where += ' AND actor_type = ?'; params.push(actor_type); }
    if (action)     { where += ' AND action LIKE ?'; params.push(`%${action}%`); }

    const [logs] = await pool.query(
      `SELECT al.*, COALESCE(u.full_name, au.full_name, 'System') AS actor_name
       FROM audit_logs al
       LEFT JOIN users u ON al.actor_type = 'user' AND al.actor_id = u.id
       LEFT JOIN admin_users au ON al.actor_type = 'admin' AND al.actor_id = au.id
       ${where}
       ORDER BY al.created_at DESC LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );
    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM audit_logs ${where}`, params
    );
    res.json({ success: true, data: logs, meta: { total, page: parseInt(page), limit: parseInt(limit) } });
  } catch (err) { next(err); }
}

// ── ADMIN: fraud flags ────────────────────────────────────
async function adminGetFraudFlags(req, res, next) {
  try {
    const [rows] = await pool.query(
      `SELECT fs.*, u.full_name, u.email, u.phone, u.status
       FROM fraud_scores fs JOIN users u ON fs.user_id = u.id
       WHERE fs.score > 40
       ORDER BY fs.score DESC`
    );
    res.json({ success: true, data: rows });
  } catch (err) { next(err); }
}

// ── ADMIN: system settings ────────────────────────────────
async function adminGetSettings(req, res, next) {
  try {
    const [rows] = await pool.query('SELECT setting_key, setting_val, description FROM system_settings ORDER BY id');
    const settings = {};
    rows.forEach(r => settings[r.setting_key] = { value: r.setting_val, description: r.description });
    res.json({ success: true, data: settings });
  } catch (err) { next(err); }
}

async function adminUpdateSettings(req, res, next) {
  try {
    const updates = req.body; // { key: value, ... }
    for (const [key, value] of Object.entries(updates)) {
      await pool.query(
        'UPDATE system_settings SET setting_val = ?, updated_by = ? WHERE setting_key = ?',
        [String(value), req.admin.id, key]
      );
    }
    await log({ actorType: 'admin', actorId: req.admin.id, action: 'settings_updated', newValue: updates, req });
    res.json({ success: true, message: 'Settings updated.' });
  } catch (err) { next(err); }
}

module.exports = {
  getProfile, updateProfile, submitKYC, getKYC,
  getNotifications, markNotificationsRead, getReferrals,
  adminGetUsers, adminUpdateUserStatus, adminApproveKYC,
  adminGetStats, adminGetAuditLogs, adminGetFraudFlags,
  adminGetSettings, adminUpdateSettings,
};
