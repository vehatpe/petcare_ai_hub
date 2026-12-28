'use strict';

/** R3 Việc 2 — quy tắc hết hạn lịch `pending` (hàm thuần, bảng biên) + cấu hình. Không cần DB. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { expiryReason, expiresAt, candidateWindow, resolvePolicy, policyFromConfig, pendingSinceMs, DEFAULT_POLICY } = require('../src/utils/booking-expiry');
const { loadConfig } = require('../src/config');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
// 10:00 giờ Việt Nam (UTC+7), thứ Hai 15/06/2026.
const NOW = Date.parse('2026-06-15T03:00:00.000Z');
const POLICY = { pendingTtlHours: 24, minLeadMinutes: 120, graceMinutes: 30, timezone: 'Asia/Ho_Chi_Minh' };
const FAR = { date: '2026-06-30', time: '10:30' };
const mk = (over = {}) => ({ status: 'pending', createdAt: new Date(NOW - 60 * MIN).toISOString(), ...FAR, ...over });
const ago = (ms) => new Date(NOW - ms).toISOString();
const reason = (b, now = NOW, policy = POLICY) => expiryReason(b, now, policy);

test('stale: quá 24 giờ kể từ lúc tạo (đúng 24h và 23h59 chưa hết hạn)', () => {
  assert.equal(reason(mk({ createdAt: ago(24 * HOUR) })), null, 'đúng 24h: chưa "quá"');
  assert.equal(reason(mk({ createdAt: ago(24 * HOUR + 1) })), 'stale', 'quá 24h 1 mili-giây');
  assert.equal(reason(mk({ createdAt: ago(24 * HOUR + MIN) })), 'stale');
  assert.equal(reason(mk({ createdAt: ago(23 * HOUR + 59 * MIN) })), null, '23h59');
  assert.equal(reason(mk({ createdAt: ago(5 * MIN) })), null);
});

test('too_close: còn dưới 120 phút tới giờ hẹn (đúng 120 phút chưa hết hạn, 119 phút hết hạn)', () => {
  // Đã chờ 40 phút (quá ân hạn 30 phút) để chỉ kiểm quy tắc giờ hẹn.
  const base = { createdAt: ago(40 * MIN) };
  assert.equal(reason(mk({ ...base, date: '2026-06-15', time: '12:00' })), null, 'đúng 120 phút');
  assert.equal(reason(mk({ ...base, date: '2026-06-15', time: '11:59' })), 'too_close', '119 phút');
  assert.equal(reason(mk({ ...base, date: '2026-06-15', time: '12:01' })), null, '121 phút');
  assert.equal(reason(mk({ ...base, date: '2026-06-15', time: '09:00' })), 'too_close', 'giờ hẹn đã qua');
  assert.equal(reason(mk({ ...base, date: '2026-06-16', time: '08:30' })), null, 'ngày mai');
});

test('đặt gấp dưới 2 giờ: chỉ hủy sau ân hạn 30 phút kể từ lúc tạo (đúng 30 phút chưa hủy)', () => {
  const urgent = { date: '2026-06-15', time: '10:30' }; // còn 30 phút
  assert.equal(reason(mk({ ...urgent, createdAt: ago(0) })), null, 'vừa tạo');
  assert.equal(reason(mk({ ...urgent, createdAt: ago(29 * MIN) })), null, '29 phút');
  assert.equal(reason(mk({ ...urgent, createdAt: ago(30 * MIN) })), null, 'đúng 30 phút');
  assert.equal(reason(mk({ ...urgent, createdAt: ago(30 * MIN + 1) })), 'too_close', 'quá 30 phút 1 mili-giây');
  assert.equal(reason(mk({ ...urgent, createdAt: ago(31 * MIN) })), 'too_close');
  // Giờ hẹn đã qua nhưng lịch vừa tạo (đặt bù) cũng được ân hạn.
  assert.equal(reason(mk({ date: '2026-06-15', time: '09:00', createdAt: ago(5 * MIN) })), null);
});

test('stale không được ân hạn: quá 24h là hủy dù giờ hẹn còn xa', () => {
  assert.equal(reason(mk({ createdAt: ago(48 * HOUR), date: '2026-07-30', time: '10:30' })), 'stale');
});

test('chỉ lịch pending mới có thể hết hạn; dữ liệu thiếu thì không hủy', () => {
  for (const status of ['confirmed', 'completed', 'cancelled', 'no_show']) {
    assert.equal(reason(mk({ status, createdAt: ago(100 * HOUR) })), null, status);
    assert.equal(expiresAt(mk({ status }), POLICY), null, `expiresAt ${status}`);
  }
  assert.equal(reason(null), null);
  assert.equal(reason(mk({ createdAt: undefined })), null);
  assert.equal(reason(mk({ createdAt: 'không phải ngày' })), null);
  assert.equal(reason(mk({ createdAt: ago(5 * MIN) }), 'rác'), null);
  // Thiếu/sai giờ hẹn: vẫn áp dụng hạn 24h nhưng không suy ra too_close.
  assert.equal(reason(mk({ date: undefined, time: undefined, createdAt: ago(40 * MIN) })), null);
  assert.equal(reason(mk({ date: '2026-06-15', time: '9:5', createdAt: ago(40 * MIN) })), null);
  assert.equal(reason(mk({ date: undefined, createdAt: ago(25 * HOUR) })), 'stale');
});

test('múi giờ: giờ hẹn so theo timezone cấu hình, không theo múi giờ máy', () => {
  // 23:30 giờ VN (16:30Z) ngày 15; hẹn 00:30 ngày 16 giờ VN = còn 60 phút.
  const now = Date.parse('2026-06-15T16:30:00.000Z');
  const b = mk({ createdAt: new Date(now - 2 * HOUR).toISOString(), date: '2026-06-16', time: '00:30' });
  assert.equal(expiryReason(b, now, POLICY), 'too_close');
  assert.equal(expiryReason(b, now, { ...POLICY, timezone: 'UTC' }), null, 'ở UTC cùng giờ hẹn còn hơn 8 giờ');
});

test('chuyển chi nhánh đặt lại mốc chờ: lịch cũ vừa chuyển không bị hủy ngay', () => {
  const old = { createdAt: ago(48 * HOUR) };
  assert.equal(reason(mk(old)), 'stale');
  assert.equal(reason(mk({ ...old, transferredAt: ago(HOUR) })), null, 'vừa chuyển 1 giờ trước');
  assert.equal(reason(mk({ ...old, transferredFrom: { providerId: 'p', at: ago(HOUR) } })), null, 'đọc từ DTO transferredFrom.at');
  assert.equal(reason(mk({ ...old, transferredAt: ago(24 * HOUR + 1) })), 'stale', 'chuyển đã quá 24h');
  assert.equal(reason(mk({ ...old, transferredAt: null })), 'stale');
  // Mốc chuyển sớm hơn createdAt (dữ liệu lạ) không làm lùi mốc chờ.
  assert.equal(pendingSinceMs(mk({ createdAt: ago(HOUR), transferredAt: ago(5 * HOUR) })), NOW - HOUR);
  // Sau khi chuyển, ân hạn 30 phút tính từ lúc chuyển.
  const urgent = { date: '2026-06-15', time: '10:30', ...old };
  assert.equal(reason(mk({ ...urgent, transferredAt: ago(10 * MIN) })), null);
  assert.equal(reason(mk({ ...urgent, transferredAt: ago(31 * MIN) })), 'too_close');
});

test('expiresAt: bằng mốc sớm nhất giữa hạn 24h và (giờ hẹn - 120 phút, không sớm hơn ân hạn)', () => {
  const created = Date.parse('2026-06-15T03:00:00.000Z'); // 10:00 VN
  const at = (b) => expiresAt({ status: 'pending', createdAt: new Date(created).toISOString(), ...b }, POLICY);
  assert.equal(at({ date: '2026-06-20', time: '10:30' }), '2026-06-16T03:00:00.000Z', 'hẹn xa: tạo + 24h');
  assert.equal(at({ date: '2026-06-16', time: '09:30' }), '2026-06-16T00:30:00.000Z', 'hẹn mai 09:30 VN: trước 07:30 VN = 00:30Z');
  assert.equal(at({ date: '2026-06-15', time: '20:00' }), '2026-06-15T11:00:00.000Z', 'hẹn 20:00 VN: trước 18:00 VN');
  assert.equal(at({ date: '2026-06-15', time: '10:40' }), '2026-06-15T03:30:00.000Z', 'đặt gấp: tạo + 30 phút ân hạn');
  assert.equal(at({ date: '2026-06-15', time: '08:00' }), '2026-06-15T03:30:00.000Z', 'giờ hẹn đã qua: vẫn có ân hạn');
  assert.equal(at({}), '2026-06-16T03:00:00.000Z', 'thiếu giờ hẹn: chỉ có hạn 24h');
  assert.equal(expiresAt({ status: 'pending', createdAt: 'x', ...FAR }, POLICY), null);
  assert.equal(expiresAt({ status: 'pending', createdAt: ago(HOUR), transferredAt: new Date(NOW).toISOString(), ...FAR }, POLICY), new Date(NOW + 24 * HOUR).toISOString(), 'tính từ lần chuyển');
});

test('expiresAt khớp expiryReason: đúng mốc thì chưa hết hạn, sau 1 phút thì hết hạn', () => {
  const slots = [['2026-06-20', '10:30'], ['2026-06-16', '09:30'], ['2026-06-15', '20:00'], ['2026-06-15', '10:40'], ['2026-06-15', '08:00']];
  for (const createdAgo of [0, 10 * MIN, 5 * HOUR, 23 * HOUR]) {
    for (const [date, time] of slots) {
      const b = { status: 'pending', createdAt: new Date(NOW - createdAgo).toISOString(), date, time };
      const deadline = Date.parse(expiresAt(b, POLICY));
      assert.equal(expiryReason(b, deadline, POLICY), null, `tại mốc ${date} ${time} tạo ${createdAgo / MIN}p trước`);
      assert.notEqual(expiryReason(b, deadline + MIN, POLICY), null, `sau mốc 1 phút ${date} ${time} tạo ${createdAgo / MIN}p trước`);
    }
  }
});

test('cấu hình khác: TTL 1 giờ, lead 0 phút', () => {
  const p = { ...POLICY, pendingTtlHours: 1, minLeadMinutes: 0 };
  assert.equal(expiryReason(mk({ createdAt: ago(HOUR + 1) }), NOW, p), 'stale');
  assert.equal(expiryReason(mk({ createdAt: ago(HOUR) }), NOW, p), null);
  const b = { createdAt: ago(40 * MIN) };
  assert.equal(expiryReason(mk({ ...b, date: '2026-06-15', time: '10:00' }), NOW, p), null, 'đúng giờ hẹn: lead 0 chưa hết hạn');
  assert.equal(expiryReason(mk({ ...b, date: '2026-06-15', time: '09:59' }), NOW, p), 'too_close');
});

test('candidateWindow: ngưỡng cho vòng lọc thô theo giờ dự án', () => {
  const w = candidateWindow(NOW, POLICY);
  assert.equal(w.staleBefore.toISOString(), '2026-06-14T03:00:00.000Z');
  assert.equal(w.graceBefore.toISOString(), '2026-06-15T02:30:00.000Z');
  assert.equal(w.closeDate, '2026-06-15');
  assert.equal(w.closeTime, '12:00');
  const late = candidateWindow(Date.parse('2026-06-15T16:30:00.000Z'), POLICY); // 23:30 VN
  assert.equal(late.closeDate, '2026-06-16');
  assert.equal(late.closeTime, '01:30');
});

test('candidateWindow là tập cha của expiryReason (vòng lọc thô không bỏ sót lịch hết hạn)', () => {
  // Mô phỏng đúng điều kiện SQL của booking.model.listPendingExpiryCandidates.
  const coarse = (b, w) => {
    const since = pendingSinceMs(b);
    return since < w.staleBefore.getTime()
      || (since < w.graceBefore.getTime() && (b.date < w.closeDate || (b.date === w.closeDate && b.time < w.closeTime)));
  };
  const slots = [['2026-06-30', '10:30'], ['2026-06-16', '09:30'], ['2026-06-15', '12:00'], ['2026-06-15', '11:59'], ['2026-06-15', '10:30'], ['2026-06-15', '08:00'], ['2026-06-14', '23:00']];
  const ages = [0, MIN, 29 * MIN, 30 * MIN, 30 * MIN + 1, 31 * MIN, HOUR, 23 * HOUR + 59 * MIN, 24 * HOUR, 24 * HOUR + 1, 30 * HOUR, 200 * HOUR];
  const w = candidateWindow(NOW, POLICY);
  let expired = 0;
  for (const age of ages) {
    for (const [date, time] of slots) {
      const b = { status: 'pending', createdAt: new Date(NOW - age).toISOString(), date, time };
      const r = expiryReason(b, NOW, POLICY);
      if (r) {
        expired += 1;
        assert.ok(coarse(b, w), `lọc thô bỏ sót ${r}: tuổi ${age / MIN}p, hẹn ${date} ${time}`);
      }
    }
  }
  assert.ok(expired > 20, 'bảng phải có đủ ca hết hạn để phép thử có ý nghĩa');
});

test('resolvePolicy / policyFromConfig: mặc định 24h/120 phút/30 phút, giá trị sai rơi về mặc định', () => {
  assert.deepEqual(resolvePolicy(), DEFAULT_POLICY);
  assert.deepEqual(resolvePolicy({ pendingTtlHours: -1, minLeadMinutes: 'x', graceMinutes: NaN, timezone: '' }), DEFAULT_POLICY);
  assert.deepEqual(policyFromConfig({ timezone: 'Asia/Bangkok', booking: { pendingTtlHours: 48, minLeadMinutes: 60, graceMinutes: 15 } }),
    { pendingTtlHours: 48, minLeadMinutes: 60, graceMinutes: 15, timezone: 'Asia/Bangkok' });
  assert.deepEqual(policyFromConfig(undefined), DEFAULT_POLICY);
});

test('config.booking / config.jobs: mặc định, biên và tắt job khi test', () => {
  const c = loadConfig({ NODE_ENV: 'development' });
  assert.deepEqual(c.booking, { durableNotifications:true, autoAllocate:true, requireCheckin:true, travelMinutes:30, requireStayDates:true, protectActivePets:true, pendingTtlHours: 24, minLeadMinutes: 120, graceMinutes: 30, reminderLeadHours: 24, reminderMinMinutes: 60, slotMinutes: 90, maxPendingPerCustomer: 10, maxAdvanceDays: 90 });
  assert.equal(c.jobs.enabled, true);
  assert.equal(c.jobs.pendingExpiryEveryMs, 300000);
  assert.equal(c.jobs.reminderEveryMs, 600000);
  assert.equal(loadConfig({ NODE_ENV: 'test' }).jobs.enabled, false, 'mặc định tắt khi NODE_ENV=test');
  assert.equal(loadConfig({ NODE_ENV: 'test', JOBS_ENABLED: 'true' }).jobs.enabled, true, 'bật tường minh vẫn được');
  assert.equal(loadConfig({ NODE_ENV: 'development', JOBS_ENABLED: 'false' }).jobs.enabled, false);
  assert.equal(loadConfig({ BOOKING_PENDING_TTL_HOURS: '1', BOOKING_MIN_LEAD_MINUTES: '0' }).booking.pendingTtlHours, 1);
  assert.equal(loadConfig({ BOOKING_PENDING_TTL_HOURS: '168', BOOKING_MIN_LEAD_MINUTES: '1440' }).booking.minLeadMinutes, 1440);
  for (const env of [
    { BOOKING_PENDING_TTL_HOURS: '0' }, { BOOKING_PENDING_TTL_HOURS: '169' }, { BOOKING_PENDING_TTL_HOURS: '1.5' }, { BOOKING_PENDING_TTL_HOURS: 'abc' },
    { BOOKING_MIN_LEAD_MINUTES: '-1' }, { BOOKING_MIN_LEAD_MINUTES: '1441' },
    { PENDING_EXPIRY_EVERY_MS: '9999' }, { PENDING_EXPIRY_EVERY_MS: '3600001' }
  ]) {
    assert.throws(() => loadConfig(env), /phải là số nguyên từ/, JSON.stringify(env));
  }
});
