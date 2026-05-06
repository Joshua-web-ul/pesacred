-- ============================================================
-- PesaCred Database Schema
-- MySQL 8.0+
-- Run: mysql -u root -p < schema.sql
-- ============================================================

CREATE DATABASE IF NOT EXISTS pesacred_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE pesacred_db;

-- ============================================================
-- 1. USERS
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  uuid          CHAR(36) NOT NULL UNIQUE DEFAULT (UUID()),
  full_name     VARCHAR(120) NOT NULL,
  email         VARCHAR(180) NOT NULL UNIQUE,
  phone         VARCHAR(20),
  password_hash VARCHAR(255),
  -- Auth
  auth_provider ENUM('email','google') DEFAULT 'email',
  google_id     VARCHAR(120),
  -- Status
  status        ENUM('active','suspended','pending_kyc') DEFAULT 'pending_kyc',
  email_verified BOOLEAN DEFAULT FALSE,
  -- Credit
  credit_score  SMALLINT UNSIGNED DEFAULT 500,
  loan_limit    DECIMAL(12,2) DEFAULT 5000.00,
  -- Referral
  referral_code VARCHAR(20) UNIQUE,
  referred_by   INT UNSIGNED,
  -- Timestamps
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  last_login    DATETIME,
  -- Security
  login_attempts TINYINT UNSIGNED DEFAULT 0,
  locked_until  DATETIME,

  FOREIGN KEY (referred_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_email (email),
  INDEX idx_status (status),
  INDEX idx_referral_code (referral_code)
) ENGINE=InnoDB;

-- ============================================================
-- 2. OTP TOKENS
-- ============================================================
CREATE TABLE IF NOT EXISTS otp_tokens (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email      VARCHAR(180) NOT NULL,
  token      VARCHAR(10) NOT NULL,
  purpose    ENUM('login','register','reset_password') DEFAULT 'login',
  expires_at DATETIME NOT NULL,
  used       BOOLEAN DEFAULT FALSE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_otp_email (email),
  INDEX idx_otp_token (token),
  INDEX idx_otp_expires (expires_at)
) ENGINE=InnoDB;

-- ============================================================
-- 3. KYC RECORDS
-- ============================================================
CREATE TABLE IF NOT EXISTS kyc_records (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id         INT UNSIGNED NOT NULL UNIQUE,
  -- Identity
  id_type         ENUM('national_id','passport','driving_license') DEFAULT 'national_id',
  id_number       VARCHAR(30) NOT NULL,
  date_of_birth   DATE,
  -- Documents (file paths / S3 keys)
  id_front_url    VARCHAR(500),
  id_back_url     VARCHAR(500),
  selfie_url      VARCHAR(500),
  -- Verification
  status          ENUM('pending','verified','rejected') DEFAULT 'pending',
  verified_at     DATETIME,
  verified_by     INT UNSIGNED,           -- admin user id
  rejection_reason VARCHAR(500),
  -- Timestamps
  submitted_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_kyc_status (status)
) ENGINE=InnoDB;

-- ============================================================
-- 4. LOANS
-- ============================================================
CREATE TABLE IF NOT EXISTS loans (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  loan_ref         VARCHAR(20) NOT NULL UNIQUE,   -- e.g. LN00124
  user_id          INT UNSIGNED NOT NULL,
  -- Amounts
  principal        DECIMAL(12,2) NOT NULL,
  processing_fee   DECIMAL(12,2) NOT NULL,
  interest_amount  DECIMAL(12,2) NOT NULL,
  total_repayment  DECIMAL(12,2) NOT NULL,
  amount_disbursed DECIMAL(12,2) NOT NULL,        -- principal - fee
  amount_paid      DECIMAL(12,2) DEFAULT 0.00,
  outstanding      DECIMAL(12,2),
  -- Terms
  term_days        TINYINT UNSIGNED NOT NULL,
  disbursed_at     DATETIME,
  due_date         DATE,
  -- Status
  status           ENUM('pending_fee','pending_approval','approved','active','completed','rejected','defaulted') DEFAULT 'pending_fee',
  rejection_reason VARCHAR(500),
  approved_by      INT UNSIGNED,
  -- Timestamps
  created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX idx_loan_user (user_id),
  INDEX idx_loan_status (status),
  INDEX idx_loan_ref (loan_ref),
  INDEX idx_loan_due (due_date)
) ENGINE=InnoDB;

-- Auto-generate loan_ref trigger
DELIMITER $$
CREATE TRIGGER before_loan_insert
BEFORE INSERT ON loans
FOR EACH ROW
BEGIN
  DECLARE next_id INT;
  SELECT AUTO_INCREMENT INTO next_id
  FROM information_schema.tables
  WHERE table_schema = DATABASE() AND table_name = 'loans';
  SET NEW.loan_ref = CONCAT('LN', LPAD(next_id, 5, '0'));
  SET NEW.outstanding = NEW.total_repayment;
END$$
DELIMITER ;

-- ============================================================
-- 5. REPAYMENTS
-- ============================================================
CREATE TABLE IF NOT EXISTS repayments (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  loan_id        INT UNSIGNED NOT NULL,
  user_id        INT UNSIGNED NOT NULL,
  amount         DECIMAL(12,2) NOT NULL,
  method         ENUM('mpesa','bank','cash') DEFAULT 'mpesa',
  mpesa_ref      VARCHAR(50),
  status         ENUM('pending','completed','failed') DEFAULT 'pending',
  paid_at        DATETIME,
  created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,

  FOREIGN KEY (loan_id) REFERENCES loans(id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX idx_repay_loan (loan_id),
  INDEX idx_repay_user (user_id),
  INDEX idx_repay_status (status)
) ENGINE=InnoDB;

-- ============================================================
-- 6. PAYMENTS (Processing fees + disbursements)
-- ============================================================
CREATE TABLE IF NOT EXISTS payments (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  txn_ref         VARCHAR(30) NOT NULL UNIQUE,   -- TXN8392010203
  loan_id         INT UNSIGNED NOT NULL,
  user_id         INT UNSIGNED NOT NULL,
  type            ENUM('processing_fee','disbursement','repayment','refund') NOT NULL,
  amount          DECIMAL(12,2) NOT NULL,
  method          ENUM('mpesa','bank') DEFAULT 'mpesa',
  -- M-Pesa
  mpesa_checkout_id  VARCHAR(100),
  mpesa_receipt_no   VARCHAR(50),
  phone_number       VARCHAR(20),
  -- Status
  status          ENUM('pending','processing','completed','failed','cancelled') DEFAULT 'pending',
  failure_reason  VARCHAR(255),
  -- Timestamps
  initiated_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
  completed_at    DATETIME,

  FOREIGN KEY (loan_id) REFERENCES loans(id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  INDEX idx_payment_loan (loan_id),
  INDEX idx_payment_txn (txn_ref),
  INDEX idx_payment_status (status),
  INDEX idx_payment_checkout (mpesa_checkout_id)
) ENGINE=InnoDB;

-- ============================================================
-- 7. REFERRALS
-- ============================================================
CREATE TABLE IF NOT EXISTS referrals (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  referrer_id    INT UNSIGNED NOT NULL,
  referred_id    INT UNSIGNED NOT NULL,
  bonus_amount   DECIMAL(10,2) DEFAULT 200.00,
  status         ENUM('pending','earned','paid') DEFAULT 'pending',
  earned_at      DATETIME,
  paid_at        DATETIME,
  created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,

  FOREIGN KEY (referrer_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (referred_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_referral (referrer_id, referred_id),
  INDEX idx_referral_referrer (referrer_id),
  INDEX idx_referral_status (status)
) ENGINE=InnoDB;

-- ============================================================
-- 8. FRAUD SCORES
-- ============================================================
CREATE TABLE IF NOT EXISTS fraud_scores (
  id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id              INT UNSIGNED NOT NULL,
  score                TINYINT UNSIGNED DEFAULT 0,   -- 0-100
  risk_level           ENUM('low','medium','high') DEFAULT 'low',
  -- Signals
  multiple_accounts    BOOLEAN DEFAULT FALSE,
  device_fingerprint   VARCHAR(255),
  ip_address           VARCHAR(45),
  ip_country           VARCHAR(60),
  loan_stacking        BOOLEAN DEFAULT FALSE,
  failed_payments      TINYINT UNSIGNED DEFAULT 0,
  suspicious_activity  BOOLEAN DEFAULT FALSE,
  -- Actions
  flagged              BOOLEAN DEFAULT FALSE,
  flagged_at           DATETIME,
  reviewed_by          INT UNSIGNED,
  review_notes         VARCHAR(500),
  -- Timestamps
  last_updated         DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  created_at           DATETIME DEFAULT CURRENT_TIMESTAMP,

  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_fraud_user (user_id),
  INDEX idx_fraud_score (score),
  INDEX idx_fraud_flagged (flagged)
) ENGINE=InnoDB;

-- ============================================================
-- 9. AUDIT LOGS
-- ============================================================
CREATE TABLE IF NOT EXISTS audit_logs (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_type  ENUM('user','admin','system') NOT NULL,
  actor_id    INT UNSIGNED,
  action      VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50),               -- 'loan', 'user', 'payment'
  entity_id   INT UNSIGNED,
  old_value   JSON,
  new_value   JSON,
  ip_address  VARCHAR(45),
  user_agent  VARCHAR(500),
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_audit_actor (actor_id),
  INDEX idx_audit_entity (entity_type, entity_id),
  INDEX idx_audit_action (action),
  INDEX idx_audit_created (created_at)
) ENGINE=InnoDB;

-- ============================================================
-- 10. NOTIFICATIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS notifications (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  title      VARCHAR(200) NOT NULL,
  message    TEXT NOT NULL,
  type       ENUM('loan','payment','system','referral','security') DEFAULT 'system',
  read_at    DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,

  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_notif_user (user_id),
  INDEX idx_notif_read (read_at)
) ENGINE=InnoDB;

-- ============================================================
-- 11. ADMIN USERS
-- ============================================================
CREATE TABLE IF NOT EXISTS admin_users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name     VARCHAR(120) NOT NULL,
  email         VARCHAR(180) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('super_admin','admin','support') DEFAULT 'support',
  status        ENUM('active','inactive') DEFAULT 'active',
  last_login    DATETIME,
  created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_admin_email (email)
) ENGINE=InnoDB;

-- ============================================================
-- 12. SYSTEM SETTINGS
-- ============================================================
CREATE TABLE IF NOT EXISTS system_settings (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  setting_key  VARCHAR(100) NOT NULL UNIQUE,
  setting_val  VARCHAR(500) NOT NULL,
  description  VARCHAR(255),
  updated_by   INT UNSIGNED,
  updated_at   DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Default settings
INSERT INTO system_settings (setting_key, setting_val, description) VALUES
('min_loan_amount',      '100',   'Minimum loan amount in KES'),
('max_loan_amount',      '50000', 'Maximum loan amount in KES'),
('processing_fee_pct',   '5',     'Processing fee percentage'),
('interest_rate_pct',    '5',     'Interest rate percentage'),
('max_loan_term_days',   '30',    'Maximum loan term in days'),
('referral_bonus_kes',   '200',   'Referral bonus amount in KES'),
('otp_expiry_minutes',   '5',     'OTP expiry in minutes'),
('email_otp_enabled',    'true',  'Enable email OTP login'),
('fraud_detection_on',   'true',  'Enable fraud detection engine'),
('mpesa_stk_active',     'true',  'M-Pesa STK Push active'),
('maintenance_mode',     'false', 'Put app in maintenance mode')
ON DUPLICATE KEY UPDATE setting_val = VALUES(setting_val);

-- Seed default super admin (password: Admin@123)
INSERT INTO admin_users (full_name, email, password_hash, role) VALUES
('Super Admin', 'admin@pesacred.co.ke',
 '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/UrXlnqLxLFzQmJX6W', 'super_admin')
ON DUPLICATE KEY UPDATE email = email;

-- ============================================================
-- VIEWS (helpful for admin queries)
-- ============================================================
CREATE OR REPLACE VIEW vw_loan_summary AS
SELECT
  l.id, l.loan_ref, l.user_id,
  u.full_name, u.email, u.phone,
  l.principal, l.processing_fee, l.total_repayment,
  l.amount_paid, l.outstanding,
  l.term_days, l.status, l.due_date,
  l.created_at, l.disbursed_at
FROM loans l
JOIN users u ON l.user_id = u.id;

CREATE OR REPLACE VIEW vw_dashboard_stats AS
SELECT
  (SELECT COUNT(*) FROM users WHERE status != 'suspended') AS total_users,
  (SELECT COUNT(*) FROM loans) AS total_loans,
  (SELECT COALESCE(SUM(principal),0) FROM loans) AS total_disbursed,
  (SELECT COUNT(*) FROM loans WHERE status = 'active') AS active_loans,
  (SELECT COALESCE(SUM(amount),0) FROM payments WHERE type='processing_fee' AND status='completed') AS total_fees_collected,
  (SELECT COUNT(*) FROM loans WHERE status = 'defaulted') AS defaulted_loans,
  (SELECT ROUND(
    (COUNT(CASE WHEN status IN ('completed') THEN 1 END) * 100.0) /
    NULLIF(COUNT(CASE WHEN status IN ('completed','defaulted') THEN 1 END),0), 1
  ) FROM loans) AS repayment_rate;
