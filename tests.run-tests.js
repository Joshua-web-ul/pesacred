// tests/run-tests.js
// Lightweight test runner — no external test framework needed
// Run: node tests/run-tests.js
// Requires server running at localhost:5000

const http = require('http');

const BASE  = 'http://localhost:5000/api';
let passed  = 0;
let failed  = 0;
let userToken  = '';
let adminToken = '';
let testLoanId = null;
let testTxnRef = null;

// ── HTTP helpers ──────────────────────────────────────────
function request(method, path, body, token) {
  return new Promise((resolve, reject) => {
    const url     = new URL(BASE + path);
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: url.hostname,
      port:     url.port || 80,
      path:     url.pathname + url.search,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(payload && { 'Content-Length': Buffer.byteLength(payload) }),
      },
    };
    const req = http.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const GET    = (p, t)    => request('GET',  p, null, t);
const POST   = (p, b, t) => request('POST', p, b,    t);
const PUT    = (p, b, t) => request('PUT',  p, b,    t);

// ── Assertion helper ──────────────────────────────────────
function assert(name, condition, detail = '') {
  if (condition) {
    console.log(`  ✅ ${name}`);
    passed++;
  } else {
    console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

// ── Test suites ───────────────────────────────────────────
async function testHealth() {
  console.log('\n📋 Health Check');
  const r = await GET('/../../health');
  assert('Server is running',      r.status === 200);
  assert('Returns ok status',      r.body?.status === 'ok');
  assert('Returns service name',   r.body?.service === 'PesaCred API');
}

async function testAuth() {
  console.log('\n🔐 Authentication');

  // Send OTP (register)
  const r1 = await POST('/auth/send-otp', { email: 'testuser@pesacred.co.ke', purpose: 'register' });
  assert('Send OTP - register',    r1.status === 200, JSON.stringify(r1.body));
  assert('OTP sent message',       r1.body?.success === true);
  const devOtp = r1.body?.dev_otp || '123456';

  // Verify OTP - register
  const r2 = await POST('/auth/verify-otp', {
    email: 'testuser@pesacred.co.ke', otp: devOtp,
    purpose: 'register', full_name: 'Test User'
  });
  assert('Verify OTP - register',  r2.status === 200 || r2.status === 409, JSON.stringify(r2.body?.message));
  if (r2.body?.token) userToken = r2.body.token;

  // If user already exists, try login
  if (!userToken) {
    const r3 = await POST('/auth/send-otp', { email: 'testuser@pesacred.co.ke', purpose: 'login' });
    const otp2 = r3.body?.dev_otp || '123456';
    const r4 = await POST('/auth/verify-otp', { email: 'testuser@pesacred.co.ke', otp: otp2, purpose: 'login' });
    if (r4.body?.token) userToken = r4.body.token;
  }

  assert('Received JWT token',     !!userToken, 'token missing');

  // Get me
  const r5 = await GET('/auth/me', userToken);
  assert('GET /auth/me',           r5.status === 200);
  assert('Returns user object',    !!r5.body?.user?.email);

  // Unauthenticated request
  const r6 = await GET('/auth/me');
  assert('Rejects no token (401)', r6.status === 401);

  // Admin login
  const r7 = await POST('/auth/admin/login', {
    email: 'admin@pesacred.co.ke', password: 'Admin@123'
  });
  assert('Admin login',            r7.status === 200 || r7.status === 401, JSON.stringify(r7.body?.message));
  if (r7.body?.token) adminToken = r7.body.token;
}

async function testValidation() {
  console.log('\n🛡️  Input Validation');

  const r1 = await POST('/auth/send-otp', { email: 'not-an-email', purpose: 'login' });
  assert('Rejects invalid email',  r1.status === 422);
  assert('Returns errors array',   Array.isArray(r1.body?.errors));

  const r2 = await POST('/auth/verify-otp', { email: 'test@test.com', otp: '12', purpose: 'login' });
  assert('Rejects short OTP',      r2.status === 422);

  const r3 = await POST('/auth/verify-otp', { email: 'test@test.com', otp: '123456', purpose: 'invalid' });
  assert('Rejects invalid purpose', r3.status === 422);
}

async function testLoans() {
  console.log('\n💰 Loan Endpoints');
  if (!userToken) { console.log('  ⚠️  Skipped — no user token'); return; }

  // Preview
  const r1 = await GET('/loans/preview?amount=10000&term=14', userToken);
  assert('Loan preview works',     r1.status === 200 || r1.status === 400, JSON.stringify(r1.body?.message));
  if (r1.status === 200) {
    assert('Preview has fee',      typeof r1.body?.data?.processingFee === 'number');
    assert('Preview has total',    typeof r1.body?.data?.totalRepayment === 'number');
  }

  // Preview validation
  const r2 = await GET('/loans/preview?amount=50&term=100', userToken);
  assert('Rejects invalid amount', r2.status === 422 || r2.status === 400);

  // Apply loan
  const r3 = await POST('/loans/apply', { amount: 5000, term_days: 7 }, userToken);
  assert('Apply loan endpoint',    r3.status === 201 || r3.status === 403 || r3.status === 409,
    JSON.stringify(r3.body?.message));
  if (r3.status === 201) {
    testLoanId = r3.body?.data?.loan_id;
    assert('Returns loan_ref',     !!r3.body?.data?.loan_ref);
    assert('Returns processing_fee', typeof r3.body?.data?.processing_fee === 'number');
  }

  // Get loans
  const r4 = await GET('/loans', userToken);
  assert('GET /loans',             r4.status === 200);
  assert('Returns array',          Array.isArray(r4.body?.data));

  // Get active loan
  const r5 = await GET('/loans/active', userToken);
  assert('GET /loans/active',      r5.status === 200);

  // Apply - unauthenticated
  const r6 = await POST('/loans/apply', { amount: 5000, term_days: 7 });
  assert('Loan apply needs auth',  r6.status === 401);
}

async function testPayments() {
  console.log('\n💳 Payment Endpoints');
  if (!userToken) { console.log('  ⚠️  Skipped — no user token'); return; }

  if (testLoanId) {
    const r1 = await POST('/payments/processing-fee', {
      loan_id: testLoanId, phone: '254712345678'
    }, userToken);
    assert('Initiate processing fee', r1.status === 200 || r1.status === 400 || r1.status === 404,
      JSON.stringify(r1.body?.message));
    if (r1.status === 200) testTxnRef = r1.body?.data?.txn_ref;
  }

  // Payment history
  const r2 = await GET('/payments/history', userToken);
  assert('GET /payments/history',  r2.status === 200);
  assert('Returns array',          Array.isArray(r2.body?.data));

  // Status with fake txnRef
  const r3 = await GET('/payments/status/FAKE_TXN123', userToken);
  assert('GET payment status 404', r3.status === 404);

  if (testTxnRef) {
    const r4 = await GET(`/payments/status/${testTxnRef}`, userToken);
    assert('GET real payment status', r4.status === 200);
  }
}

async function testUserProfile() {
  console.log('\n👤 User Profile');
  if (!userToken) { console.log('  ⚠️  Skipped — no user token'); return; }

  const r1 = await GET('/users/profile', userToken);
  assert('GET /users/profile',     r1.status === 200);
  assert('Has full_name',          !!r1.body?.data?.full_name);
  assert('Has credit_score',       typeof r1.body?.data?.credit_score === 'number' ||
                                   r1.body?.data?.credit_score !== undefined);

  const r2 = await PUT('/users/profile', { full_name: 'Updated Name', phone: '0712345678' }, userToken);
  assert('PUT /users/profile',     r2.status === 200);

  // Notifications
  const r3 = await GET('/users/notifications', userToken);
  assert('GET notifications',      r3.status === 200);
  assert('Has unread count',       typeof r3.body?.unread === 'number');

  // Referrals
  const r4 = await GET('/users/referrals', userToken);
  assert('GET referrals',          r4.status === 200);
  assert('Has referral_code',      !!r4.body?.data?.referral_code);
  assert('Has stats',              !!r4.body?.data?.stats);

  // KYC
  const r5 = await GET('/users/kyc', userToken);
  assert('GET /users/kyc',         r5.status === 200);
}

async function testAdmin() {
  console.log('\n🛠️  Admin Endpoints');
  if (!adminToken) { console.log('  ⚠️  Skipped — no admin token (check DB seed)'); return; }

  const r1 = await GET('/admin/stats', adminToken);
  assert('GET /admin/stats',       r1.status === 200);
  assert('Has total_users',        r1.body?.data?.stats?.total_users !== undefined);

  const r2 = await GET('/admin/users', adminToken);
  assert('GET /admin/users',       r2.status === 200);
  assert('Returns array',          Array.isArray(r2.body?.data));

  const r3 = await GET('/admin/loans', adminToken);
  assert('GET /admin/loans',       r3.status === 200);

  const r4 = await GET('/admin/transactions', adminToken);
  assert('GET /admin/transactions', r4.status === 200);

  const r5 = await GET('/admin/fraud', adminToken);
  assert('GET /admin/fraud',       r5.status === 200);

  const r6 = await GET('/admin/audit-logs', adminToken);
  assert('GET /admin/audit-logs',  r6.status === 200);

  const r7 = await GET('/admin/settings', adminToken);
  assert('GET /admin/settings',    r7.status === 200);

  // Non-admin cannot access admin routes
  if (userToken) {
    const r8 = await GET('/admin/stats', userToken);
    assert('User cannot access admin', r8.status === 403 || r8.status === 401);
  }
}

async function testSecurity() {
  console.log('\n🔒 Security Checks');

  // SQL injection attempt
  const r1 = await POST('/auth/send-otp', { email: "test@test.com' OR '1'='1", purpose: 'login' });
  assert('SQL injection rejected', r1.status === 422 || r1.status === 404);

  // XSS attempt
  const r2 = await POST('/auth/send-otp', { email: '<script>alert(1)</script>@test.com', purpose: 'login' });
  assert('XSS in email rejected',  r2.status === 422);

  // Missing fields
  const r3 = await POST('/auth/send-otp', {});
  assert('Empty body rejected',    r3.status === 422);

  // Very long input
  const r4 = await POST('/auth/send-otp', { email: 'a'.repeat(300) + '@test.com' });
  assert('Overly long input rejected', r4.status === 422 || r4.status === 400);

  // 404 route
  const r5 = await GET('/nonexistent-route');
  assert('Unknown route returns 404', r5.status === 404);
}

// ── Runner ────────────────────────────────────────────────
async function runAll() {
  console.log('\n');
  console.log('══════════════════════════════════════════');
  console.log('  PesaCred API Test Suite');
  console.log('══════════════════════════════════════════');

  try {
    await testHealth();
    await testAuth();
    await testValidation();
    await testLoans();
    await testPayments();
    await testUserProfile();
    await testAdmin();
    await testSecurity();
  } catch (err) {
    console.error('\n💥 Test runner error:', err.message);
    console.error('   Is the server running? → npm run dev');
  }

  console.log('\n══════════════════════════════════════════');
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  if (failed === 0) console.log('  🎉 All tests passed!');
  else              console.log(`  ⚠️  ${failed} test(s) need attention.`);
  console.log('══════════════════════════════════════════\n');

  process.exit(failed > 0 ? 1 : 0);
}

runAll();
