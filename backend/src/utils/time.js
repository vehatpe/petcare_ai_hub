'use strict';
// All "today"/"now" logic goes through here so it follows APP_TIMEZONE, not the server zone.

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const DEFAULT_TZ = 'Asia/Ho_Chi_Minh';

/**
 * Returns { date, time } for an instant in a time zone.
 * Canonical call: nowInTz(date, timeZone). Also tolerates nowInTz(timeZone, date)
 * and nowInTz(timeZone) (= now) so every caller gets a valid result.
 */
function nowInTz(a, b) {
  let date;
  let timeZone;
  if (typeof a === 'string') { timeZone = a; date = b instanceof Date ? b : new Date(); }
  else { date = a instanceof Date ? a : new Date(); timeZone = typeof b === 'string' ? b : DEFAULT_TZ; }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  const hour = String(Number(get('hour')) % 24).padStart(2, '0');
  const ymd = `${get('year')}-${get('month')}-${get('day')}`;
  return { date: ymd, time: `${hour}:${get('minute')}` };
}

const todayInTz = (date, timeZone) => nowInTz(date, timeZone).date;

function isValidYmd(s) {
  if (typeof s !== 'string') return false;
  const m = YMD_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function addDays(ymd, n) {
  const m = YMD_RE.exec(ymd);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}

/** ISO weekday (1 = Monday .. 7 = Sunday) computed purely in UTC from YYYY-MM-DD. */
function weekdayOf(ymd) {
  const m = YMD_RE.exec(ymd);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const day = d.getUTCDay();
  return day === 0 ? 7 : day;
}

/** Whole months between a birth date and today (both YYYY-MM-DD). */
function monthsBetween(birthYmd, todayYmd) {
  const b = YMD_RE.exec(birthYmd);
  const t = YMD_RE.exec(todayYmd);
  let months = (+t[1] - +b[1]) * 12 + (+t[2] - +b[2]);
  if (+t[3] < +b[3]) months -= 1;
  return Math.max(0, months);
}

function ageLabel(birthYmd, todayYmd) {
  const months = monthsBetween(birthYmd, todayYmd);
  if (months < 1) return 'dưới 1 tháng';
  if (months < 24) return `${months} tháng`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest ? `${years} tuổi ${rest} tháng` : `${years} tuổi`;
}

module.exports = { nowInTz, todayInTz, isValidYmd, addDays, addDaysYmd: addDays, weekdayOf, monthsBetween, ageLabel };
