// routes/index.js — master router
const express = require('express');
const { body, query, param } = require('express-validator');
const { validate, asyncHandler } = require('../middleware/validate');
const { protect, adminProtect, requireRole } = require('../middleware/auth');
const rateLimit = require('express-rate-limit');

const authCtrl    = require('../controllers/authController');
const loanCtrl    = require('../controllers/loanController');
const payCtrl     = require('../controllers/paymentController');
const userCtrl    = require('../controllers/userController');

const router = express.Router();

// ── Rate limiters ─────────────────────────────────────────
const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, max: 5,
  message: { success: false, message: 'Too many OTP requests. Please wait 10 minutes.' },
  standardHeaders: true, legacyHeaders: false,
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10,
  message: { success: false, message: 'Too many login attempts. Please wait 15 minutes.' },
});

// ============================================================
// AUTH ROUTES  /api/auth/*
// ============================================================
router.post('/auth/send-otp',
  otpLimiter,
  [body('email').isEmail().normalizeEmail().withMessage('Valid email required'),
   body('purpose').optional().isIn(['login','register','reset_password'])],
  validate,
  asyncHandler(authCtrl.sendOTP)
);

router.post('/auth/verify-otp',
  loginLimiter,
  [body('email').isEmail().normalizeEmail(),
   body('otp').isLength({ min:6, max:6 }).isNumeric().withMessage('OTP must be 6 digits'),
   body('purpose').optional().isIn(['login','register','reset_password']),
   body('full_name').if(body('purpose').equals('register')).notEmpty().withMessage('Full name required for registration')],
  validate,
  asyncHandler(authCtrl.verifyOTP)
);

router.post('/auth/admin/login',
  loginLimiter,
  [body('email').isEmail().normalizeEmail(),
   body('password').notEmpty()],
  validate,
  asyncHandler(authCtrl.adminLogin)
);

router.get('/auth/me', protect, asyncHandler(authCtrl.getMe));

// ============================================================
// USER ROUTES  /api/users/*
// ============================================================
router.get('/users/profile',       protect, asyncHandler(userCtrl.getProfile));
router.put('/users/profile',
  protect,
  [body('full_name').optional().notEmpty(),
   body('phone').optional().isMobilePhone()],
  validate,
  asyncHandler(userCtrl.updateProfile)
);

router.post('/users/kyc',
  protect,
  [body('id_type').isIn(['national_id','passport','driving_license']),
   body('id_number').notEmpty().withMessage('ID number required'),
   body('date_of_birth').isDate().withMessage('Valid date of birth required'),
   body('id_front_url').notEmpty(),
   body('selfie_url').notEmpty()],
  validate,
  asyncHandler(userCtrl.submitKYC)
);

router.get('/users/kyc',            protect, asyncHandler(userCtrl.getKYC));
router.get('/users/notifications',  protect, asyncHandler(userCtrl.getNotifications));
router.put('/users/notifications/read', protect, asyncHandler(userCtrl.markNotificationsRead));
router.get('/users/referrals',      protect, asyncHandler(userCtrl.getReferrals));

// ============================================================
// LOAN ROUTES  /api/loans/*
// ============================================================
router.get('/loans/preview',
  protect,
  [query('amount').isFloat({ min: 100 }), query('term').isInt({ min: 1, max: 30 })],
  validate,
  asyncHandler(loanCtrl.previewLoan)
);

router.post('/loans/apply',
  protect,
  [body('amount').isFloat({ min: 100, max: 50000 }).withMessage('Amount must be 100–50,000'),
   body('term_days').isInt({ min: 1, max: 30 }).withMessage('Term must be 1–30 days')],
  validate,
  asyncHandler(loanCtrl.applyLoan)
);

router.get('/loans',         protect, asyncHandler(loanCtrl.getUserLoans));
router.get('/loans/active',  protect, asyncHandler(loanCtrl.getActiveLoan));
router.get('/loans/:id',
  protect,
  [param('id').isInt()],
  validate,
  asyncHandler(loanCtrl.getLoanById)
);

// ============================================================
// PAYMENT ROUTES  /api/payments/*
// ============================================================
router.post('/payments/processing-fee',
  protect,
  [body('loan_id').isInt().withMessage('Valid loan ID required'),
   body('phone').notEmpty().withMessage('Phone number required')],
  validate,
  asyncHandler(payCtrl.initiateProcessingFee)
);

router.post('/payments/repay',
  protect,
  [body('loan_id').isInt(),
   body('amount').isFloat({ min: 1 }),
   body('phone').notEmpty()],
  validate,
  asyncHandler(payCtrl.initiateRepayment)
);

router.get('/payments/status/:txnRef', protect, asyncHandler(payCtrl.getPaymentStatus));
router.get('/payments/history',        protect, asyncHandler(payCtrl.getPaymentHistory));

// M-Pesa callback — no auth (Safaricom calls this directly)
router.post('/payments/mpesa/callback', asyncHandler(payCtrl.mpesaCallback));

// ============================================================
// ADMIN ROUTES  /api/admin/*
// ============================================================
const adminRouter = express.Router();
adminRouter.use(adminProtect);

// Dashboard
adminRouter.get('/stats', asyncHandler(userCtrl.adminGetStats));

// Users
adminRouter.get('/users', asyncHandler(userCtrl.adminGetUsers));
adminRouter.put('/users/:id/status',
  requireRole('super_admin','admin'),
  [body('status').isIn(['active','suspended']),
   body('reason').optional().notEmpty()],
  validate,
  asyncHandler(userCtrl.adminUpdateUserStatus)
);
adminRouter.put('/users/:userId/kyc',
  requireRole('super_admin','admin'),
  [body('action').isIn(['approve','reject'])],
  validate,
  asyncHandler(userCtrl.adminApproveKYC)
);

// Loans
adminRouter.get('/loans', asyncHandler(loanCtrl.adminGetLoans));
adminRouter.put('/loans/:id/approve',
  requireRole('super_admin','admin'),
  asyncHandler(loanCtrl.approveLoan)
);
adminRouter.put('/loans/:id/reject',
  requireRole('super_admin','admin'),
  [body('reason').notEmpty().withMessage('Rejection reason required')],
  validate,
  asyncHandler(loanCtrl.rejectLoan)
);

// Transactions
adminRouter.get('/transactions', asyncHandler(payCtrl.adminGetTransactions));

// Fraud
adminRouter.get('/fraud', asyncHandler(userCtrl.adminGetFraudFlags));

// Audit logs
adminRouter.get('/audit-logs', asyncHandler(userCtrl.adminGetAuditLogs));

// Settings
adminRouter.get('/settings', asyncHandler(userCtrl.adminGetSettings));
adminRouter.put('/settings',
  requireRole('super_admin'),
  asyncHandler(userCtrl.adminUpdateSettings)
);

router.use('/admin', adminRouter);

module.exports = router;
