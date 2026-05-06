# PesaCred API Documentation
## Version 1.0.0 | Base URL: `https://api.pesacred.co.ke/api`

---

## Authentication
All protected endpoints require a Bearer token in the `Authorization` header:
```
Authorization: Bearer <jwt_token>
```

---

## 1. AUTH ENDPOINTS

### POST `/auth/send-otp`
Send OTP to email for login or registration.

**Body:**
```json
{ "email": "user@gmail.com", "purpose": "login" }
```
`purpose`: `login` | `register` | `reset_password`

**Response 200:**
```json
{ "success": true, "message": "Verification code sent to user@gmail.com" }
```

---

### POST `/auth/verify-otp`
Verify OTP and get JWT token.

**Body (login):**
```json
{ "email": "user@gmail.com", "otp": "123456", "purpose": "login" }
```
**Body (register):**
```json
{ "email": "user@gmail.com", "otp": "123456", "purpose": "register",
  "full_name": "John Mwangi", "referred_by_code": "PETER1234" }
```

**Response 200:**
```json
{
  "success": true,
  "token": "eyJhbGciOiJIUzI1NiIs...",
  "user": {
    "id": "uuid-here", "full_name": "John Mwangi",
    "email": "user@gmail.com", "status": "pending_kyc",
    "credit_score": 500, "loan_limit": 5000, "referral_code": "JOHNM1234"
  }
}
```

---

### POST `/auth/admin/login`
Admin login (email + password).

**Body:** `{ "email": "admin@pesacred.co.ke", "password": "Admin@123" }`

**Response 200:** `{ "success": true, "token": "...", "admin": { ... } }`

---

### GET `/auth/me` 🔒
Get current authenticated user.

---

## 2. USER ENDPOINTS 🔒

### GET `/users/profile`
Returns full profile with loan stats, KYC status, referral earnings.

### PUT `/users/profile`
**Body:** `{ "full_name": "John Mwangi", "phone": "0712345678" }`

### POST `/users/kyc`
Submit KYC documents.
**Body:**
```json
{
  "id_type": "national_id", "id_number": "12345678",
  "date_of_birth": "1995-05-12",
  "id_front_url": "https://storage.../front.jpg",
  "id_back_url": "https://storage.../back.jpg",
  "selfie_url": "https://storage.../selfie.jpg"
}
```

### GET `/users/kyc`
Get user's KYC record and status.

### GET `/users/notifications?page=1&limit=20`
Returns notifications with `unread` count.

### PUT `/users/notifications/read`
Mark all notifications as read.

### GET `/users/referrals`
Returns referral code, stats, and referral list.

---

## 3. LOAN ENDPOINTS 🔒

### GET `/loans/preview?amount=10000&term=14`
Preview loan calculations before applying.

**Response 200:**
```json
{
  "data": {
    "principal": 10000, "termDays": 14,
    "processingFee": 500, "interestAmount": 500,
    "totalRepayment": 10500, "amountDisbursed": 9500,
    "dueDate": "2024-05-24T..."
  }
}
```

---

### POST `/loans/apply`
Apply for a loan.
**Body:** `{ "amount": 10000, "term_days": 14 }`

**Response 201:**
```json
{
  "data": {
    "loan_id": 1, "loan_ref": "LN00001",
    "principal": 10000, "processing_fee": 500,
    "total_repayment": 10500, "amount_disbursed": 9500,
    "term_days": 14, "due_date": "...", "status": "pending_fee"
  }
}
```

**Errors:**
- `403` — KYC not complete
- `409` — Active loan already exists
- `403` — Fraud risk flagged

---

### GET `/loans?status=active&page=1&limit=10`
Get user's loans. Filter by `status`: `pending_fee | pending_approval | active | completed | rejected | defaulted`

### GET `/loans/active`
Get current active loan (returns `null` if none).

### GET `/loans/:id`
Get single loan details.

---

## 4. PAYMENT ENDPOINTS 🔒

### POST `/payments/processing-fee`
Initiate M-Pesa STK push for upfront processing fee.
**Body:** `{ "loan_id": 1, "phone": "0712345678" }`

**Response 200:**
```json
{
  "data": {
    "txn_ref": "TXN1715340000123",
    "checkout_request_id": "ws_CO_...",
    "amount": 500, "phone": "0712345678"
  }
}
```

---

### POST `/payments/repay`
Initiate M-Pesa STK push for loan repayment.
**Body:** `{ "loan_id": 1, "amount": 5000, "phone": "0712345678" }`

---

### GET `/payments/status/:txnRef`
Poll payment status. Call every 3 seconds until `completed` or `failed`.

**Response:**
```json
{
  "data": {
    "txn_ref": "TXN...", "type": "processing_fee",
    "amount": 500, "status": "completed",
    "mpesa_receipt_no": "PGK1234ABCD",
    "completed_at": "2024-05-10T10:30:00Z"
  }
}
```
`status`: `pending | processing | completed | failed`

---

### GET `/payments/history?page=1&limit=20`
All user payment transactions.

---

### POST `/payments/mpesa/callback`
**⚠️ Safaricom-only endpoint.** Called automatically by Safaricom Daraja after STK push.
No authentication. Must be publicly accessible (not behind VPN/firewall).

---

## 5. ADMIN ENDPOINTS 🔒 (Admin JWT required)

### GET `/admin/stats`
Dashboard summary stats.

**Response:**
```json
{
  "data": {
    "stats": {
      "total_users": 1245, "total_loans": 890,
      "total_disbursed": 1240000, "active_loans": 120,
      "total_fees_collected": 62000, "defaulted_loans": 18,
      "repayment_rate": 92.1
    },
    "recentLoans": [...],
    "fraudFlags": [...]
  }
}
```

### GET `/admin/users?status=active&search=john&page=1`
All users with KYC status, fraud score, loan counts.

### PUT `/admin/users/:id/status`
**Body:** `{ "status": "suspended", "reason": "Fraud detected" }`

### PUT `/admin/users/:userId/kyc`
**Body:** `{ "action": "approve" }` or `{ "action": "reject", "reason": "..." }`

### GET `/admin/loans?status=pending_approval&search=LN00124`
All loans. Filter and search.

### PUT `/admin/loans/:id/approve`
Approve loan → triggers disbursement + notification.

### PUT `/admin/loans/:id/reject`
**Body:** `{ "reason": "Insufficient credit score." }`

### GET `/admin/transactions?type=processing_fee&status=completed`
All payments/transactions.

### GET `/admin/fraud`
All flagged users with fraud scores > 40.

### GET `/admin/audit-logs?actor_type=admin&action=loan_approved`
Full audit trail.

### GET `/admin/settings`
System settings key-value pairs.

### PUT `/admin/settings`
**Body:** `{ "processing_fee_pct": "6", "max_loan_amount": "75000" }`
Super admin only.

---

## Error Responses

All errors follow this format:
```json
{ "success": false, "message": "Human-readable error message" }
```

**Validation errors (422):**
```json
{
  "success": false, "message": "Validation failed",
  "errors": [{ "field": "email", "message": "Valid email required" }]
}
```

**HTTP Status Codes:**
| Code | Meaning |
|------|---------|
| 200  | OK |
| 201  | Created |
| 400  | Bad Request |
| 401  | Unauthorized (no/invalid token) |
| 403  | Forbidden (insufficient permission) |
| 404  | Not Found |
| 409  | Conflict (duplicate) |
| 422  | Validation Error |
| 429  | Too Many Requests |
| 500  | Internal Server Error |

---

## Loan Status Flow

```
pending_fee → pending_approval → active → completed
                              ↘ rejected
                                         ↘ defaulted
```

---

## M-Pesa Integration Flow

```
Frontend → POST /payments/processing-fee
        → Safaricom STK Push sent to user's phone
        → User enters PIN on phone
        → Safaricom calls POST /payments/mpesa/callback
        → Backend updates loan status
        → Frontend polls GET /payments/status/:txnRef every 3s
        → Shows success/failure screen
```

---

## Deployment Guide

### Step 1 — Setup MySQL
```bash
mysql -u root -p < schema.sql
```

### Step 2 — Configure environment
```bash
cp .env.example .env
# Fill in all values in .env
```

### Step 3 — Install dependencies
```bash
npm install
```

### Step 4 — Run locally
```bash
npm run dev        # Development (nodemon)
npm start          # Production
npm test           # Tests (server must be running)
```

### Step 5 — Deploy to Railway/Render
```bash
# Push to GitHub, then connect repo to Railway.app or Render.com
# Set all .env variables in the platform dashboard
# Railway auto-detects Node.js and runs npm start
```

### Step 6 — M-Pesa Callback URL
Set `MPESA_CALLBACK_URL` to your public URL:
```
https://api.yourdomain.com/api/payments/mpesa/callback
```
Must be HTTPS and publicly accessible (not localhost).

### Step 7 — PlanetScale / AWS RDS (Production DB)
```bash
# PlanetScale (recommended):
# 1. Create database at planetscale.com
# 2. Get connection string
# 3. Set DB_HOST, DB_USER, DB_PASSWORD, DB_NAME in .env
# 4. Run: mysql -h HOST -u USER -p DB_NAME < schema.sql
```

### Production Security Checklist
- [ ] Change `JWT_SECRET` to a 64+ char random string
- [ ] Set `NODE_ENV=production`
- [ ] Remove `dev_otp` from OTP response (already gated by NODE_ENV)
- [ ] Set `MPESA_ENV=production`
- [ ] Enable HTTPS only
- [ ] Set restrictive CORS origin in server.js
- [ ] Rotate admin password from `Admin@123`
- [ ] Set up database backups
- [ ] Configure log monitoring (e.g. Logtail, Datadog)
