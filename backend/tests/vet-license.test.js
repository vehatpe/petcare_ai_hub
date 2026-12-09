'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EXPIRING_SOON_DAYS, licenseStatus, isExpiredAt } = require('../src/utils/vet-license');

test('licenseStatus handles null/empty as unknown', () => {
  assert.equal(licenseStatus(null, '2026-06-01'), 'unknown');
  assert.equal(licenseStatus(undefined, '2026-06-01'), 'unknown');
  assert.equal(licenseStatus('', '2026-06-01'), 'unknown');
});

test('licenseStatus: expired only strictly after expiresOn (expiresOn < refYmd)', () => {
  assert.equal(licenseStatus('2026-05-31', '2026-06-01'), 'expired');
  assert.equal(licenseStatus('2026-06-01', '2026-06-01'), 'expiring');
});

test('licenseStatus: expiring within 30 days, valid beyond 30 days', () => {
  assert.equal(EXPIRING_SOON_DAYS, 30);
  assert.equal(licenseStatus('2026-07-01', '2026-06-01'), 'expiring');
  assert.equal(licenseStatus('2026-07-02', '2026-06-01'), 'valid');
});

test('isExpiredAt: null is never expired; expired only when expiresOn < ymd', () => {
  assert.equal(isExpiredAt(null, '2026-06-01'), false);
  assert.equal(isExpiredAt('2026-06-01', '2026-06-01'), false);
  assert.equal(isExpiredAt('2026-05-31', '2026-06-01'), true);
});
