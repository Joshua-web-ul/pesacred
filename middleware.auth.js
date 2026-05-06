// middleware/auth.js
const jwt = require('jsonwebtoken');
const { pool } = require('../config/database');
require('dotenv').config();

// ── Verify User JWT ───────────────────────────────────────
async function protect(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'No token provided. Please log in.' });
    }

    const token = header.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });
      }
      return res.status(401).json({ success: false, message: 'Invalid token.' });
    }

    // Fetch fresh user from DB
    const [rows] = await pool.query(
      'SELECT id, uuid, full_name, email, phone, status, email_verified, credit_score, loan_limit FROM users WHERE id = ?',
      [decoded.id]
    );
    if (!rows.length) {
      return res.status(401).json({ success: false, message: 'User no longer exists.' });
    }

    const user = rows[0];
    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, message: 'Your account has been suspended. Contact support.' });
    }

    req.user = user;
    next();
  } catch (err) {
    console.error('Auth middleware error:', err);
    res.status(500).json({ success: false, message: 'Authentication error.' });
  }
}

// ── Verify Admin JWT ──────────────────────────────────────
async function adminProtect(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Admin token required.' });
    }

    const token = header.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ success: false, message: 'Invalid or expired admin token.' });
    }

    if (decoded.type !== 'admin') {
      return res.status(403).json({ success: false, message: 'Admin access required.' });
    }

    const [rows] = await pool.query(
      'SELECT id, full_name, email, role, status FROM admin_users WHERE id = ?',
      [decoded.id]
    );
    if (!rows.length || rows[0].status !== 'active') {
      return res.status(403).json({ success: false, message: 'Admin account not found or inactive.' });
    }

    req.admin = rows[0];
    next();
  } catch (err) {
    console.error('Admin auth error:', err);
    res.status(500).json({ success: false, message: 'Authentication error.' });
  }
}

// ── Role guard (use after adminProtect) ───────────────────
function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.admin?.role)) {
      return res.status(403).json({ success: false, message: `Requires role: ${roles.join(' or ')}` });
    }
    next();
  };
}

// ── Sign tokens ───────────────────────────────────────────
function signUserToken(user) {
  return jwt.sign(
    { id: user.id, uuid: user.uuid, email: user.email, type: 'user' },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function signAdminToken(admin) {
  return jwt.sign(
    { id: admin.id, email: admin.email, role: admin.role, type: 'admin' },
    process.env.JWT_SECRET,
    { expiresIn: '12h' }
  );
}

module.exports = { protect, adminProtect, requireRole, signUserToken, signAdminToken };
