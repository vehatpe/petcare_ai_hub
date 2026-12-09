'use strict';

const { addDaysYmd } = require('./time');

const EXPIRING_SOON_DAYS = 30;

function toYmdOrNull(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (!s) return null;
  return s.slice(0, 10);
}

/**
 * Trang thai han CCHN so voi ngay tham chieu `refYmd` (YYYY-MM-DD).
 * - `unknown`: chua co ngay het han (NULL)
 * - `expired`: expiresOn < refYmd (het han SAU ngay ghi tren chung chi)
 * - `expiring`: 0 <= expiresOn - refYmd <= expiringDays (mac dinh 30 ngay)
 * - `valid`: con lai
 */
function licenseStatus(expiresOn, refYmd, expiringDays = EXPIRING_SOON_DAYS) {
  const ymd = toYmdOrNull(expiresOn);
  if (!ymd) return 'unknown';
  if (ymd < refYmd) return 'expired';
  const threshold = addDaysYmd(refYmd, expiringDays);
  if (ymd <= threshold) return 'expiring';
  return 'valid';
}

function isExpiredAt(expiresOn, ymd) {
  const exp = toYmdOrNull(expiresOn);
  if (!exp) return false;
  return exp < ymd;
}

module.exports = {
  EXPIRING_SOON_DAYS,
  toYmdOrNull,
  licenseStatus,
  isExpiredAt
};
