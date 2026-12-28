'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHealthService } = require('../src/services/health.service');

const build = (booking) => createHealthService({
  config: { timezone: 'Asia/Ho_Chi_Minh' },
  clock: () => new Date('2026-06-10T03:00:00Z'),
  models: {
    bookings: { getForVet: async () => booking },
    pets: { getById: async () => ({ id: 'p', name: 'Bơ' }) },
    audit: { log: async () => {} },
    health: {
      listWeights: async () => [{ id: 'w' }], listAddenda: async () => [], listVaccinations: async () => [], listMedicalRecords: async () => [],
      getMedicalRecordByBooking: async () => null
    }
  }
});

test('bác sĩ hết quyền xem lịch sử thú cưng khi lịch đã cũ hoặc bị hủy', async () => {
  for (const [status, date, restricted] of [['confirmed', '2025-01-01', false], ['completed', '2026-06-01', false], ['completed', '2026-01-01', true], ['cancelled', '2026-06-10', true]]) {
    const r = await build({ id: 'b', petId: 'p', status, date, time: '07:00' }).getVetBookingDetail({ id: 'v' }, 'b');
    assert.equal(Boolean(r.historyRestricted), restricted, `${status} ${date}`);
    assert.equal(r.weights.length, restricted ? 0 : 1);
  }
});
