// server.js — PesaCred API Entry Point
require('dotenv').config();

const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const morgan     = require('morgan');
const rateLimit  = require('express-rate-limit');

const { testConnection } = require('./config/database');
const routes             = require('./routes/index');
const { errorHandler }   = require('./middleware/validate');

const app  = express();
const PORT = process.env.PORT || 5000;

// ── Security headers ──────────────────────────────────────
app.use(helmet());
app.set('trust proxy', 1);

// ── CORS ──────────────────────────────────────────────────
app.use(cors({
  origin: [
    process.env.FRONTEND_URL || 'http://localhost:3000',
    /\.pesacred\.co\.ke$/,       // allow any pesacred subdomain
  ],
  methods:     ['GET','POST','PUT','DELETE','PATCH','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization','X-Device-Fingerprint'],
  credentials: true,
}));

// ── Body parsing ──────────────────────────────────────────
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Request logging ───────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ── Global rate limit ─────────────────────────────────────
app.use('/api', rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max:      parseInt(process.env.RATE_LIMIT_MAX)        || 100,
  message:  { success: false, message: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders:   false,
}));

// ── Health check ──────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status:      'ok',
    service:     'PesaCred API',
    version:     '1.0.0',
    environment: process.env.NODE_ENV,
    timestamp:   new Date().toISOString(),
  });
});

// ── API routes ────────────────────────────────────────────
app.use('/api', routes);

// ── 404 handler ───────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// ── Global error handler ──────────────────────────────────
app.use(errorHandler);

// ── Start server ──────────────────────────────────────────
async function start() {
  await testConnection();
  app.listen(PORT, () => {
    console.log('');
    console.log('  ██████╗ ███████╗███████╗ █████╗  ██████╗██████╗ ███████╗██████╗ ');
    console.log('  ██╔══██╗██╔════╝██╔════╝██╔══██╗██╔════╝██╔══██╗██╔════╝██╔══██╗');
    console.log('  ██████╔╝█████╗  ███████╗███████║██║     ██████╔╝█████╗  ██║  ██║');
    console.log('  ██╔═══╝ ██╔══╝  ╚════██║██╔══██║██║     ██╔══██╗██╔══╝  ██║  ██║');
    console.log('  ██║     ███████╗███████║██║  ██║╚██████╗██║  ██║███████╗██████╔╝');
    console.log('  ╚═╝     ╚══════╝╚══════╝╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝╚══════╝╚═════╝ ');
    console.log('');
    console.log(`  🚀 PesaCred API running on port ${PORT}`);
    console.log(`  📍 Environment: ${process.env.NODE_ENV}`);
    console.log(`  🔗 Health: http://localhost:${PORT}/health`);
    console.log(`  📡 API Base: http://localhost:${PORT}/api`);
    console.log('');
  });
}

start().catch(err => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});

module.exports = app;
