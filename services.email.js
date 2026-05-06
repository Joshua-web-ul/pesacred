// services/emailService.js
const nodemailer = require('nodemailer');
require('dotenv').config();

const transporter = nodemailer.createTransport({
  host:   process.env.EMAIL_HOST || 'smtp.gmail.com',
  port:   parseInt(process.env.EMAIL_PORT) || 587,
  secure: process.env.EMAIL_SECURE === 'true',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

// ── OTP Email ──────────────────────────────────────────────
async function sendOTPEmail(email, otp, purpose = 'login') {
  const purposeLabels = {
    login:          'Sign In',
    register:       'Account Verification',
    reset_password: 'Password Reset',
  };
  const label = purposeLabels[purpose] || 'Verification';

  const html = `
  <!DOCTYPE html>
  <html>
  <head><meta charset="UTF-8">
  <style>
    body{font-family:'Segoe UI',Arial,sans-serif;background:#f4faf6;margin:0;padding:0;}
    .wrap{max-width:520px;margin:32px auto;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);}
    .header{background:linear-gradient(135deg,#136b2e,#1a8c3c);padding:32px 40px;text-align:center;}
    .header h1{color:#fff;font-size:26px;margin:0;font-weight:800;letter-spacing:-0.5px;}
    .header p{color:rgba(255,255,255,0.8);font-size:13px;margin:6px 0 0;}
    .body{padding:36px 40px;}
    .otp-box{background:#e8f5ec;border-radius:16px;padding:24px;text-align:center;margin:24px 0;}
    .otp-code{font-size:42px;font-weight:800;letter-spacing:10px;color:#136b2e;font-family:monospace;}
    .otp-note{font-size:13px;color:#7a9485;margin-top:8px;}
    .warning{background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:14px 18px;font-size:13px;color:#92400e;margin-top:20px;}
    .footer{padding:20px 40px;border-top:1px solid #e8f5ec;text-align:center;font-size:12px;color:#7a9485;}
    .footer a{color:#1a8c3c;text-decoration:none;}
    h2{font-size:20px;color:#0d1f14;margin:0 0 8px;}
    p{color:#3d5a47;font-size:15px;line-height:1.6;margin:0 0 12px;}
  </style>
  </head>
  <body>
  <div class="wrap">
    <div class="header">
      <h1>PesaCred</h1>
      <p>Fast Credit. Real Trust.</p>
    </div>
    <div class="body">
      <h2>${label} Code</h2>
      <p>Use the code below to complete your ${label.toLowerCase()}. It expires in <strong>${process.env.OTP_EXPIRY_MINUTES || 5} minutes</strong>.</p>
      <div class="otp-box">
        <div class="otp-code">${otp}</div>
        <div class="otp-note">⏱ Expires in ${process.env.OTP_EXPIRY_MINUTES || 5} minutes</div>
      </div>
      <div class="warning">
        🔒 <strong>Security notice:</strong> Never share this code with anyone. PesaCred staff will never ask for your OTP.
      </div>
    </div>
    <div class="footer">
      <p>© ${new Date().getFullYear()} PesaCred. All rights reserved.</p>
      <p><a href="#">Privacy Policy</a> &nbsp;·&nbsp; <a href="#">Terms of Service</a></p>
    </div>
  </div>
  </body>
  </html>`;

  return transporter.sendMail({
    from:    process.env.EMAIL_FROM || 'PesaCred <noreply@pesacred.co.ke>',
    to:      email,
    subject: `${otp} is your PesaCred ${label} code`,
    html,
    text: `Your PesaCred ${label} code is: ${otp}\nExpires in ${process.env.OTP_EXPIRY_MINUTES || 5} minutes.\nNever share this code.`,
  });
}

// ── Loan Approved Email ───────────────────────────────────
async function sendLoanApprovedEmail(email, name, loanData) {
  const html = `
  <!DOCTYPE html><html><head><meta charset="UTF-8">
  <style>body{font-family:'Segoe UI',Arial,sans-serif;background:#f4faf6;} .wrap{max-width:520px;margin:32px auto;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);} .header{background:linear-gradient(135deg,#136b2e,#1a8c3c);padding:32px 40px;text-align:center;} .header h1{color:#fff;font-size:26px;margin:0;font-weight:800;} .body{padding:36px 40px;} .amount-box{background:#e8f5ec;border-radius:16px;padding:24px;text-align:center;margin:20px 0;} .amount{font-size:38px;font-weight:800;color:#136b2e;} .row{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid #e8f5ec;font-size:14px;} .row:last-child{border:none;} .label{color:#7a9485;} .value{font-weight:600;color:#0d1f14;}</style>
  </head><body>
  <div class="wrap">
    <div class="header"><h1>🎉 Loan Approved!</h1></div>
    <div class="body">
      <p>Hi <strong>${name}</strong>,</p>
      <p>Congratulations! Your loan has been approved and disbursed to your M-Pesa.</p>
      <div class="amount-box"><div class="amount">KES ${loanData.amountDisbursed?.toLocaleString()}</div><p style="color:#7a9485;margin:6px 0 0;">Sent to your M-Pesa</p></div>
      <div class="row"><span class="label">Loan Amount</span><span class="value">KES ${loanData.principal?.toLocaleString()}</span></div>
      <div class="row"><span class="label">Loan Reference</span><span class="value">${loanData.loanRef}</span></div>
      <div class="row"><span class="label">Repayment Date</span><span class="value">${loanData.dueDate}</span></div>
      <div class="row"><span class="label">Total Repayment</span><span class="value">KES ${loanData.totalRepayment?.toLocaleString()}</span></div>
    </div>
  </div></body></html>`;

  return transporter.sendMail({
    from:    process.env.EMAIL_FROM,
    to:      email,
    subject: `Your PesaCred loan of KES ${loanData.principal?.toLocaleString()} has been disbursed`,
    html,
  });
}

// ── Payment Reminder Email ────────────────────────────────
async function sendPaymentReminderEmail(email, name, loanData) {
  return transporter.sendMail({
    from:    process.env.EMAIL_FROM,
    to:      email,
    subject: `⚠️ Payment reminder — KES ${loanData.outstanding?.toLocaleString()} due on ${loanData.dueDate}`,
    html: `<p>Hi ${name}, your loan of KES ${loanData.outstanding?.toLocaleString()} is due on ${loanData.dueDate}. Please make your repayment to avoid penalties.</p>`,
  });
}

module.exports = { sendOTPEmail, sendLoanApprovedEmail, sendPaymentReminderEmail };
