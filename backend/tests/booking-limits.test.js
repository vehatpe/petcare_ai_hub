'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { loadConfig } = require('../src/config');

test('giới hạn đặt trước và số lịch chờ của mỗi khách', async () => {
  const app = await startTestApp({ env: { BOOKING_MAX_ADVANCE_DAYS: '90', BOOKING_MAX_PENDING: '2' } });
  try {
    const c = await app.registerCustomer();
    const pet = await app.createPet(c.token);
    const spa = (await app.call('GET', '/services?category=grooming')).data[0];
    const book = (date, time) => app.call('POST', '/bookings', { token: c.token, body: { petId: pet.id, serviceId: spa.id, date, time, healthDeclaration: true } });
    assert.equal((await book('2099-01-05', '07:00')).status, 422);
    assert.equal((await book('2026-06-12', '07:00')).status, 201);
    assert.equal((await book('2026-06-12', '08:30')).status, 201);
    const third = await book('2026-06-12', '10:00');
    assert.equal(third.status, 409);
    assert.match(third.message, /chờ xác nhận/);
  } finally {
    await app.close();
  }
});

test('AI mặc định chỉ dùng tài liệu đã duyệt', () => {
  const { rag } = loadConfig({ NODE_ENV: 'test' });
  assert.equal(rag.requireApproved, true);
  assert.equal(rag.generalFallback, false);
});
