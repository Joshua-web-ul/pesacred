# PesaCred — Full Stack Fintech Loan App
**Fast Credit. Real Trust.**

A complete, production-ready loan management system.

## 📁 File Map (restore folder structure before running)

| Output File                  | Goes Into                           |
|------------------------------|-------------------------------------|
| server.js                    | /server.js                          |
| schema.sql                   | /schema.sql                         |
| package.json                 | /package.json                       |
| env.example                  | /.env.example → copy to .env        |
| API_DOCS.md                  | /API_DOCS.md                        |
| config.database.js           | /config/database.js                 |
| controllers.auth.js          | /controllers/authController.js      |
| controllers.loan.js          | /controllers/loanController.js      |
| controllers.payment.js       | /controllers/paymentController.js   |
| controllers.user.js          | /controllers/userController.js      |
| middleware.auth.js           | /middleware/auth.js                 |
| middleware.validate.js       | /middleware/validate.js             |
| routes.index.js              | /routes/index.js                    |
| services.email.js            | /services/emailService.js           |
| services.mpesa.js            | /services/mpesaService.js           |
| services.fraud.js            | /services/fraudService.js           |
| utils.auditLogger.js         | /utils/auditLogger.js               |
| tests.run-tests.js           | /tests/run-tests.js                 |

## 🚀 Setup in 5 Steps

### 1. Restore folder structure
mkdir -p pesacred-backend/{config,controllers,middleware,routes,services,utils,tests}
# Then rename/move files per the table above

### 2. Install dependencies
cd pesacred-backend && npm install

### 3. Create MySQL database
mysql -u root -p < schema.sql
# Default admin: admin@pesacred.co.ke / Admin@123

### 4. Configure environment
cp env.example .env
# Fill in DB credentials, Gmail SMTP, M-Pesa Daraja keys

### 5. Run
npm run dev       # Development
npm start         # Production
npm test          # API test suite (server must be running)

## 📡 Key API Endpoints

POST /api/auth/send-otp          — Send OTP email
POST /api/auth/verify-otp        — Verify OTP, get JWT
POST /api/auth/admin/login       — Admin login
GET  /api/loans/preview          — Loan calculation
POST /api/loans/apply            — Apply for loan
POST /api/payments/processing-fee — Pay fee via M-Pesa STK
POST /api/payments/mpesa/callback — Safaricom webhook
GET  /api/admin/stats            — Dashboard stats
PUT  /api/admin/loans/:id/approve — Approve loan

See API_DOCS.md for full reference.

## 🌐 Deploy
- Backend: Railway.app or Render.com (connect GitHub repo)
- Database: PlanetScale (serverless MySQL, free tier)
- Frontend: Netlify (drag-and-drop HTML files)
