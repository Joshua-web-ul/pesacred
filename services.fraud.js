// services/fraudService.js
const { pool } = require('../config/database');

// ── Score weights ─────────────────────────────────────────
const WEIGHTS = {
  multiple_accounts:   35,
  loan_stacking:       25,
  failed_payments:     15,  // per failure, max 30
  suspicious_ip:       10,
  unverified_kyc:      10,
  rapid_applications:  10,
};

// ── Main: evaluate user fraud risk ───────────────────────
async function evaluateUser(userId, ipAddress, deviceFingerprint) {
  const conn = await pool.getConnection();
  try {
    let score = 0;
    const signals = {};

    // 1. Multiple accounts from same IP or device
    const [sameIP] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM fraud_scores
       WHERE ip_address = ? AND user_id != ?`,
      [ipAddress, userId]
    );
    if (sameIP[0].cnt > 0) {
      signals.multiple_accounts = true;
      score += WEIGHTS.multiple_accounts;
    }

    const [sameDevice] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM fraud_scores
       WHERE device_fingerprint = ? AND user_id != ?`,
      [deviceFingerprint, userId]
    );
    if (sameDevice[0].cnt > 0) {
      signals.multiple_accounts = true;
      score = Math.max(score, WEIGHTS.multiple_accounts);
    }

    // 2. Loan stacking — active loan + new application
    const [activeLoans] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM loans
       WHERE user_id = ? AND status IN ('active','approved','pending_approval')`,
      [userId]
    );
    if (activeLoans[0].cnt > 1) {
      signals.loan_stacking = true;
      score += WEIGHTS.loan_stacking;
    }

    // 3. Failed payments count
    const [failedPay] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM payments
       WHERE user_id = ? AND status = 'failed'
       AND initiated_at > DATE_SUB(NOW(), INTERVAL 30 DAY)`,
      [userId]
    );
    const failedCount = failedPay[0].cnt;
    if (failedCount > 0) {
      signals.failed_payments = failedCount;
      score += Math.min(failedCount * WEIGHTS.failed_payments, 30);
    }

    // 4. Rapid loan applications (>3 in 24 hours)
    const [rapidApps] = await conn.query(
      `SELECT COUNT(*) AS cnt FROM loans
       WHERE user_id = ?
       AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)`,
      [userId]
    );
    if (rapidApps[0].cnt > 3) {
      signals.rapid_applications = true;
      score += WEIGHTS.rapid_applications;
    }

    // 5. KYC not verified
    const [kyc] = await conn.query(
      `SELECT status FROM kyc_records WHERE user_id = ?`,
      [userId]
    );
    if (!kyc.length || kyc[0].status !== 'verified') {
      signals.unverified_kyc = true;
      score += WEIGHTS.unverified_kyc;
    }

    // Cap at 100
    score = Math.min(score, 100);
    const riskLevel = score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low';
    const flagged   = score >= 70;

    // Upsert fraud score
    await conn.query(
      `INSERT INTO fraud_scores
         (user_id, score, risk_level, multiple_accounts, device_fingerprint,
          ip_address, loan_stacking, failed_payments, suspicious_activity, flagged, flagged_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         score = VALUES(score),
         risk_level = VALUES(risk_level),
         multiple_accounts = VALUES(multiple_accounts),
         device_fingerprint = VALUES(device_fingerprint),
         ip_address = VALUES(ip_address),
         loan_stacking = VALUES(loan_stacking),
         failed_payments = VALUES(failed_payments),
         suspicious_activity = VALUES(suspicious_activity),
         flagged = VALUES(flagged),
         flagged_at = IF(VALUES(flagged) = 1 AND flagged = 0, NOW(), flagged_at),
         last_updated = NOW()`,
      [
        userId, score, riskLevel,
        signals.multiple_accounts ? 1 : 0,
        deviceFingerprint || null,
        ipAddress || null,
        signals.loan_stacking ? 1 : 0,
        failedCount || 0,
        flagged ? 1 : 0,
        flagged ? 1 : 0,
        flagged ? new Date() : null,
      ]
    );

    // Audit log if newly flagged
    if (flagged) {
      await conn.query(
        `INSERT INTO audit_logs (actor_type, action, entity_type, entity_id, new_value)
         VALUES ('system', 'fraud_flag_raised', 'user', ?, ?)`,
        [userId, JSON.stringify({ score, riskLevel, signals })]
      );
    }

    return { score, riskLevel, flagged, signals };
  } finally {
    conn.release();
  }
}

// ── Check if user is blocked ──────────────────────────────
async function isUserBlocked(userId) {
  const [rows] = await pool.query(
    `SELECT flagged, risk_level FROM fraud_scores WHERE user_id = ?`,
    [userId]
  );
  if (!rows.length) return false;
  return rows[0].flagged && rows[0].risk_level === 'high';
}

module.exports = { evaluateUser, isUserBlocked };
