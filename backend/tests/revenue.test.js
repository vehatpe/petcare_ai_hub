'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBookingService } = require('../src/services/booking.service');

test('doanh thu: cộng theo dịch vụ/ngày, chặn khoảng ngày sai', async () => {
  const rows = [
    { day: '2026-06-02', providerId: 'a', providerName: 'A', serviceName: 'Khám', count: 2, total: 200000 },
    { day: '2026-06-01', providerId: 'a', providerName: 'A', serviceName: 'Tắm', count: 1, total: 50000 }
  ];
  const service = createBookingService({ models: { bookings: { revenueRows: async () => rows } }, config: { timezone: 'Asia/Ho_Chi_Minh', booking: {} }, clock: () => new Date('2026-06-10T03:00:00Z') });
  const r = await service.revenue('a', {});
  assert.equal(r.from, '2026-06-01');
  assert.equal(r.total, 250000);
  assert.equal(r.count, 3);
  assert.deepEqual(r.byDay.map((d) => d.name), ['2026-06-01', '2026-06-02']);
  await assert.rejects(service.revenue('a', { from: '2026-02-30', to: '2026-03-01' }));
  await assert.rejects(service.revenue('a', { from: '2026-07-01' }));
});

test('doanh thu admin: chia cột theo tháng và quý, chặn kỳ sai', async () => {
  const rows = [{ day: '2026-02-03', providerId: 'a', providerName: 'A', serviceName: 'Khám', count: 1, total: 100 },
    { day: '2026-05-09', providerId: 'a', providerName: 'A', serviceName: 'Khám', count: 2, total: 300 }];
  const service = createBookingService({ models: { bookings: { revenueRows: async () => rows } }, config: { timezone: 'Asia/Ho_Chi_Minh', booking: {} }, clock: () => new Date('2026-06-10T03:00:00Z') });
  const m = await service.revenue(null, { period: 'month', year: '2026' });
  assert.equal(m.buckets.length, 12);
  assert.equal(m.buckets[4].total, 300);
  const q = await service.revenue(null, { period: 'quarter', year: '2026' });
  assert.deepEqual(q.buckets.map((b) => b.total), [100, 300, 0, 0]);
  await assert.rejects(service.revenue(null, { period: 'week' }));
});
