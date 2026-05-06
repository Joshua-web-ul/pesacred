// middleware/validate.js
const { validationResult } = require('express-validator');

// ── Run express-validator checks and return errors ────────
function validate(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({
      success: false,
      message: 'Validation failed',
      errors:  errors.array().map(e => ({ field: e.path, message: e.msg })),
    });
  }
  next();
}

// ── Centralised async error wrapper ──────────────────────
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

// ── Global error handler (mount last in server.js) ───────
function errorHandler(err, req, res, next) {
  console.error(`[${new Date().toISOString()}] ERROR:`, err.message);
  if (process.env.NODE_ENV === 'development') console.error(err.stack);

  // MySQL duplicate entry
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ success: false, message: 'A record with these details already exists.' });
  }
  // MySQL foreign key
  if (err.code === 'ER_NO_REFERENCED_ROW_2') {
    return res.status(400).json({ success: false, message: 'Referenced record not found.' });
  }

  const status  = err.statusCode || 500;
  const message = err.isOperational ? err.message : 'Internal server error. Please try again.';
  res.status(status).json({ success: false, message });
}

// ── App error class for operational errors ────────────────
class AppError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode   = statusCode;
    this.isOperational = true;
  }
}

module.exports = { validate, asyncHandler, errorHandler, AppError };
