// utils/auditLogger.js
const { pool } = require('../config/database');

async function log({ actorType, actorId, action, entityType, entityId, oldValue, newValue, req }) {
  try {
    const ip        = req?.ip || req?.headers?.['x-forwarded-for'] || null;
    const userAgent = req?.headers?.['user-agent']?.slice(0, 500) || null;

    await pool.query(
      `INSERT INTO audit_logs
         (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actorType,
        actorId   || null,
        action,
        entityType || null,
        entityId   || null,
        oldValue   ? JSON.stringify(oldValue) : null,
        newValue   ? JSON.stringify(newValue) : null,
        ip,
        userAgent,
      ]
    );
  } catch (err) {
    // Non-fatal — log but don't crash the request
    console.error('Audit log failed:', err.message);
  }
}

module.exports = { log };
