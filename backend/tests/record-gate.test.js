const test = require('node:test');
const assert = require('node:assert/strict');
const { recordGate } = require('../src/utils/visit-guards');

const config = { timezone: 'Asia/Ho_Chi_Minh' };
const clock = () => new Date('2026-12-31T07:30:00+07:00');
const booking = { id: 'b1', status: 'confirmed', date: '2026-12-31', time: '07:00' };
const models = (checkedInAt) => ({ care: { state: async () => ({ checkinRequired: true, checkedInAt }) } });

test('recordGate: chưa tới giờ, chưa check-in, đủ điều kiện', async () => {
  // Chưa tới giờ: chỉ bị chặn khi khách chưa check-in; đã check-in thì mở ngay.
  assert.equal(await recordGate(models(null), config, clock, { ...booking, etaTime: '08:00' }), 'not_started');
  assert.equal(await recordGate(models('x'), config, clock, { ...booking, etaTime: '08:00' }), null);
  assert.equal(await recordGate(models(null), config, clock, booking), 'checkin');
  assert.equal(await recordGate(models('2026-12-31T00:00:00Z'), config, clock, booking), null);
  assert.equal(await recordGate(models(null), config, clock, { ...booking, status: 'completed' }), null);
});
