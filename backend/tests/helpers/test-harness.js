'use strict';
/**
 * Synchronous harness cho các test viết theo kiểu `createTestApp / request / makeToken`
 * (b1-vet-chain.test.js). Dùng Express app thật + DB giả in-memory (fake-models).
 * Khác harness.js (async, tự mở cổng): ở đây `state` được trả về ngay để test seed dữ liệu trực tiếp.
 */
const jwt = require('jsonwebtoken');
const { createApp } = require('../../src/app');
const { loadConfig } = require('../../src/config');
const { createFakeModels } = require('./fake-models');

function createTestApp({ clock, env = {}, ai } = {}) {
  const config = loadConfig({
    NODE_ENV: 'test', JWT_SECRET: 'test-secret-test-secret-test-secret-123', BCRYPT_COST: '4', AUTH_RATE_LIMIT_MAX: '1000',
    SERVE_FRONTEND: 'false', BOOKING_DURABLE_NOTIFICATIONS: 'false', BOOKING_REQUIRE_CHECKIN: 'false', BOOKING_AUTO_ALLOCATE:'false', BOOKING_VET_TRAVEL_MINUTES:'0', BOOKING_REQUIRE_STAY_DATES:'false', BOOKING_PROTECT_ACTIVE_PETS:'false', RAG_MIN_SCORE: '0.6', RAG_TOP_K: '3', RAG_CACHE_TTL_MS: '0', FORGOT_PASSWORD_MIN_MS: '0', ...env
  });
  const { models, testHelpers } = createFakeModels();
  const aiImpl = ai || { embed: async () => { throw new Error('no ai'); }, generate: async () => { throw new Error('no ai'); } };
  const app = createApp({
    models, config, ai: aiImpl,
    clock: clock || (() => new Date()),
    logger: process.env.DBG ? console : { error() {}, warn() {} }
  });
  return { app, state: testHelpers.state, models, testHelpers, config };
}

/** Gọi API: mở cổng tạm cho mỗi request rồi đóng. Trả { status, body, headers }. */
async function request(app, method, path, body, token) {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: {
        ...(body !== undefined && body !== null ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined
    });
    let json = null;
    try { json = await res.json(); } catch (_) { /* no body */ }
    return { status: res.status, body: json, headers: res.headers };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Ký JWT đúng định dạng auth.service (sub = userId, claim `tv` = tokenVersion). */
function makeToken(user, config) {
  return jwt.sign(
    { role: user.role, tv: Number(user.tokenVersion || 0) },
    config.jwtSecret,
    { algorithm: 'HS256', subject: user.id, expiresIn: '1d' }
  );
}

module.exports = { createTestApp, request, makeToken };
