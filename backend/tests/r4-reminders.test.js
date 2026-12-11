'use strict';

/**
 * R4 — liên hệ cơ sở khi sát giờ + nhắc lịch (app thật + DB giả).
 * DB giả không bắt lỗi kiểu/ràng buộc SQL: phần SQL thật (migration 025, khóa READPAST, chạy đua) do smoke-bookings.js kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { createBookingService } = require('../src/services/booking.service');
const { createNotificationService } = require('../src/services/notification.service');
const { loadConfig } = require('../src/config');
const { isReminderDue, candidateWindow, resolvePolicy, policyFromConfig } = require('../src/utils/booking-reminder');
const { bookingReminder } = require('../src/utils/email-templates');
const { build } = require('../src/utils/notification-types');

const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN
const NOW_MS = Date.parse(NOW);
const SECRET = 'SECRET-NOTE';
const PHONE = '0281234567';
const uid = (n) => `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, '0')}`;

// ---------- Hàm thuần ----------
const conf = (date, time, extra = {}) => ({ status: 'confirmed', date, time, ...extra });

test('isReminderDue: bảng biên 24h / 60 phút / qua ngày / múi giờ', () => {
  const due = (b, now = NOW_MS, o) => isReminderDue(b, now, o);
  assert.equal(due(conf('2026-06-16', '10:00')), true, 'đúng 24h còn lại -> nhắc');
  assert.equal(due(conf('2026-06-16', '10:01')), false, '24h01 -> chưa');
  assert.equal(due(conf('2026-06-15', '11:01')), true, '61 phút -> nhắc');
  assert.equal(due(conf('2026-06-15', '11:00')), false, 'đúng 60 phút -> KHÔNG (cần > 60)');
  assert.equal(due(conf('2026-06-15', '10:59')), false, '59 phút -> không');
  assert.equal(due(conf('2026-06-15', '09:00')), false, 'đã qua giờ -> không');
  // Qua ngày: 23:30 giờ VN = 16:30Z
  const late = Date.parse('2026-06-15T16:30:00.000Z');
  assert.equal(due(conf('2026-06-16', '00:30'), late), false, 'đúng 60 phút qua nửa đêm');
  assert.equal(due(conf('2026-06-16', '00:45'), late), true);
  assert.equal(due(conf('2026-06-16', '23:30'), late), true, 'đúng 24h qua ngày');
  assert.equal(due(conf('2026-06-16', '23:31'), late), false);
  // Đổi múi giờ: cùng thời điểm, cùng ô (ngày, giờ), kết quả đổi theo config.timezone
  const slot = conf('2026-06-16', '03:30');
  assert.equal(due(slot, NOW_MS, { timezone: 'Asia/Ho_Chi_Minh' }), true); // còn 17h30
  assert.equal(due(slot, NOW_MS, { timezone: 'UTC' }), false); // còn 24h30
  // Trạng thái / cờ / dữ liệu xấu
  for (const status of ['pending', 'cancelled', 'completed', 'no_show']) assert.equal(due({ ...conf('2026-06-16', '09:00'), status }), false, status);
  assert.equal(due(conf('2026-06-16', '09:00', { reminderSentAt: '2026-06-15T01:00:00.000Z' })), false);
  assert.equal(due(conf('16/06/2026', '09:00')), false);
  assert.equal(due(conf('2026-06-16', '9:00')), false);
  assert.equal(due(null), false);
  assert.equal(due(conf('2026-06-16', '09:00'), NaN), false);
  // Tham số tùy chỉnh
  assert.equal(due(conf('2026-06-17', '09:00'), NOW_MS, { leadHours: 48 }), true);
  assert.equal(due(conf('2026-06-15', '10:30'), NOW_MS, { minMinutes: 0 }), true);
  assert.deepEqual(resolvePolicy({ leadHours: -1, minMinutes: 'x' }), { leadHours: 24, minMinutes: 60, timezone: 'Asia/Ho_Chi_Minh' });
  assert.deepEqual(policyFromConfig(loadConfig({ NODE_ENV: 'test' })), { leadHours: 24, minMinutes: 60, timezone: 'Asia/Ho_Chi_Minh' });
});

test('candidateWindow là tập CHA của isReminderDue (không lọt biên do làm tròn phút)', () => {
  for (const offsetSec of [0, 1, 30, 59]) {
    const now = NOW_MS + offsetSec * 1000;
    const w = candidateWindow(now);
    for (let m = -30; m <= 24 * 60 + 30; m += 1) {
      const t = new Date(NOW_MS + m * 60000 + 7 * 3600000); // ngày/giờ VN của lịch
      const date = t.toISOString().slice(0, 10);
      const time = t.toISOString().slice(11, 16);
      if (isReminderDue(conf(date, time), now)) {
        const inside = (date > w.fromDate || (date === w.fromDate && time >= w.fromTime)) && (date < w.toDate || (date === w.toDate && time <= w.toTime));
        assert.ok(inside, `${date} ${time} lệch cửa sổ (offset ${offsetSec}s)`);
      }
    }
  }
});

test('config R4: mặc định, biên, và 24h phải lớn hơn số phút tối thiểu', () => {
  const c = loadConfig({ NODE_ENV: 'test' });
  assert.equal(c.booking.reminderLeadHours, 24);
  assert.equal(c.booking.reminderMinMinutes, 60);
  assert.equal(c.jobs.reminderEveryMs, 600000);
  assert.throws(() => loadConfig({ NODE_ENV: 'test', BOOKING_REMINDER_LEAD_HOURS: '1' }));
  assert.throws(() => loadConfig({ NODE_ENV: 'test', REMINDER_EVERY_MS: '5' }));
  assert.throws(() => loadConfig({ NODE_ENV: 'test', BOOKING_REMINDER_LEAD_HOURS: '2', BOOKING_REMINDER_MIN_MINUTES: '720' }), /lớn hơn/);
});

test('mẫu email bookingReminder: chỉ dữ liệu hệ thống; số sai định dạng bị bỏ; không đặt liên kết tel:', () => {
  const base = { appBaseUrl: 'https://x.vn', serviceName: 'Khám', providerName: 'PK A', whenText: '16/06/2026 10:00' };
  const ok = bookingReminder({ ...base, providerPhone: PHONE });
  assert.match(ok.text, /Gọi cơ sở: 0281234567/);
  assert.ok(!/tel:/.test(ok.html));
  for (const bad of ['javascript:alert(1)', '<b>1</b>', 'abc', '12']) {
    const m = bookingReminder({ ...base, providerPhone: bad });
    assert.ok(!/Gọi cơ sở/.test(m.text + m.html), bad);
  }
  assert.ok(!/Gọi cơ sở/.test(bookingReminder(base).text));
});

test('ngoại lệ số điện thoại bị KHÓA: chỉ booking.reminder nhận providerPhone', () => {
  const { NOTIFICATION_TYPES } = require('../src/utils/notification-types');
  const params = { audience: 'customer', bookingId: uid(1), serviceName: 'Khám', providerName: 'PK', petName: 'Bơ', whenText: '16/06/2026 10:00', providerPhone: PHONE };
  const rejected = [];
  for (const type of Object.values(NOTIFICATION_TYPES)) {
    if (type === 'booking.reminder') continue;
    try { build(type, params); } catch (e) { rejected.push(type); continue; }
    assert.fail(`${type} không được chấp nhận providerPhone`);
  }
  assert.ok(rejected.length > 5);
  assert.match(build('booking.reminder', params).body, /Gọi cơ sở: 0281234567/);
  assert.ok(!/0281234567/.test(build('booking.reminder', { ...params, audience: 'vet' }).body));
});

// ---------- Dịch vụ + API (DB giả) ----------
async function world({ mailer = null, withMail = true } = {}) {
  const warns = [];
  const logger = { error() {}, warn: (...a) => warns.push(a), info() {} };
  const sent = [];
  const fakeMailer = mailer || { async send(m) { sent.push(m); return { sent: true }; } };
  const app = await startTestApp({ now: NOW, logger, mailer: withMail ? fakeMailer : undefined });
  const { state } = app.testHelpers;
  const mkProv = (id, name, extra = {}) => ({ id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false, phone: PHONE, ...extra });
  state.providers.push(mkProv('r-root', 'Chuỗi Gốc'), mkProv('r-b1', 'Chi nhánh Một', { parentProviderId: 'r-root', phone: '0287654321' }), mkProv('r-nophone', 'Cơ sở Không SĐT', { phone: null }));
  const mkSvc = (id, providerId) => ({ id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name: `Khám ${id}`, priceVnd: 100000, unit: 'lượt', slotCapacity: 5, isSample: false, active: true });
  state.services.push(mkSvc('rsv-root', 'r-root'), mkSvc('rsv-b1', 'r-b1'), mkSvc('rsv-np', 'r-nophone'));
  let seq = 0;
  const mkUser = (role, providerId, extra = {}) => {
    seq += 1;
    const u = { id: uid(seq), role, status: 'active', fullName: `Người ${seq}`, email: `r${seq}@r4.test`, phone: `09700000${String(seq).padStart(2, '0')}`, providerId, ...extra };
    state.users.push(u);
    return u;
  };
  const prov = mkUser('provider', 'r-root');
  const vet = mkUser('vet', 'r-root');
  const clock = () => app.clock.current;
  const notificationService = createNotificationService({ models: app.models, config: app.config, clock, logger });
  const svc = createBookingService({ models: app.models, config: app.config, clock, notificationService, logger, mailer: withMail ? fakeMailer : null });
  const customers = [];
  for (let i = 0; i < 3; i += 1) {
    const c = await app.registerCustomer();
    c.pet = await app.createPet(c.token, { name: `Pet${i}` });
    customers.push(c);
  }
  const raw = (id) => state.bookings.find((b) => b.id === id);
  let slotSeq = 0;
  /** Tạo lịch qua API (ngày duy nhất), rồi đặt thẳng trạng thái/ngày/giờ trong DB giả. */
  const book = async (c, { serviceId = 'rsv-root', status = 'confirmed', date = '2026-06-16', time = '09:00', vetId = null } = {}) => {
    slotSeq += 1;
    const res = await app.call('POST', '/bookings', { token: c.token, body: { petId: c.pet.id, serviceId, date: `2026-08-${String(slotSeq).padStart(2, '0')}`, time: '09:30', notes: SECRET } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const row = raw(res.data.id);
    Object.assign(row, { status, date, time, vetId, confirmedAt: status === 'confirmed' ? NOW : null });
    return res.data.id;
  };
  const inbox = (c) => state.notifications.filter((n) => n.userId === (c.user ? c.user.id : c.id) && n.type === 'booking.reminder');
  return { app, state, svc, book, raw, inbox, vet, prov, customers, sent, warns, clock, tok: (u) => makeToken(u, app.config) };
}
const settle = () => new Promise((r) => setImmediate(r));

test('nhắc đúng MỘT lần: khách nhận kèm số cơ sở; gọi lại không nhắc; chỉ dữ liệu hệ thống', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const [c1] = w.customers;
  const id = await w.book(c1);
  const r1 = await w.svc.sendDueReminders();
  assert.deepEqual(r1, { checked: 1, reminded: 1, skipped: 0 });
  await settle();
  const n = w.inbox(c1);
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Nhắc lịch hẹn sắp tới');
  assert.match(n[0].body, /Chuỗi Gốc/);
  assert.match(n[0].body, /Gọi cơ sở: 0281234567/);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].type, 'bookingReminder');
  assert.match(w.sent[0].text, /Gọi cơ sở: 0281234567/);
  assert.ok(w.raw(id).reminderSentAt);
  const r2 = await w.svc.sendDueReminders();
  assert.deepEqual(r2, { checked: 0, reminded: 0, skipped: 0 });
  await settle();
  assert.equal(w.inbox(c1).length, 1);
  assert.equal(w.sent.length, 1);
  const blob = JSON.stringify([w.state.notifications, w.sent]);
  assert.ok(!blob.includes(SECRET), 'không lộ ghi chú');
});

test('cơ sở không có số: nhắc vẫn gửi, không có đoạn "Gọi cơ sở"', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  await w.book(w.customers[0], { serviceId: 'rsv-np' });
  await w.svc.sendDueReminders();
  await settle();
  assert.ok(!/Gọi cơ sở/.test(w.inbox(w.customers[0])[0].body));
  assert.ok(!/Gọi cơ sở/.test(w.sent[0].text));
});

test('ngoài cửa sổ hoặc sai trạng thái: không nhắc', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const [c1, c2, c3] = w.customers;
  await w.book(c1, { date: '2026-06-16', time: '10:01' }); // 24h01
  await w.book(c2, { date: '2026-06-15', time: '11:00' }); // đúng 60 phút
  await w.book(c3, { status: 'pending' });
  await w.book(c1, { status: 'cancelled' });
  await w.book(c2, { status: 'completed' });
  await w.book(c3, { status: 'no_show' });
  const r = await w.svc.sendDueReminders();
  assert.equal(r.reminded, 0);
  assert.equal(w.state.notifications.filter((n) => n.type === 'booking.reminder').length, 0);
  assert.equal(w.sent.length, 0);
  // Lịch xác nhận muộn (còn < 24h) được nhắc ở lần quét kế tiếp
  await w.book(c1, { date: '2026-06-15', time: '13:00' });
  assert.equal((await w.svc.sendDueReminders()).reminded, 1);
});

test('bác sĩ được gắn nhận câu riêng, không nhận số; khách khác không nhận', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const [c1, c2] = w.customers;
  await w.book(c1, { vetId: w.vet.id });
  await w.svc.sendDueReminders();
  await settle();
  const v = w.inbox(w.vet);
  assert.equal(v.length, 1);
  assert.match(v[0].body, /^Bạn có lịch khám lúc /);
  assert.ok(!/0281234567/.test(v[0].body));
  assert.equal(w.inbox(c2).length, 0);
  assert.equal(w.sent.length, 1, 'chỉ email cho khách');
});

test('chuyển chi nhánh đặt lại cờ; xác nhận lại thì nhắc lần hai (khóa theo số lần chuyển) với số chi nhánh mới', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const c = w.customers[0];
  const id = await w.book(c);
  await w.svc.sendDueReminders();
  await settle();
  assert.equal(w.inbox(c).length, 1);
  const x = await w.app.call('POST', `/bookings/${id}/transfer-branch`, { token: c.token, body: { serviceId: 'rsv-b1', date: '2026-06-17', time: '14:00' } });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  assert.equal(w.raw(id).reminderSentAt, null, 'cờ nhắc được đặt lại');
  assert.equal((await w.svc.sendDueReminders()).reminded, 0, 'đang pending -> không nhắc');
  Object.assign(w.raw(id), { status: 'confirmed', date: '2026-06-16', time: '09:00' });
  assert.equal((await w.svc.sendDueReminders()).reminded, 1);
  await settle();
  const n = w.inbox(c);
  assert.equal(n.length, 2, 'lần nhắc thứ hai không bị coi là trùng');
  assert.match(n[1].body, /Chi nhánh Một/);
  assert.match(n[1].body, /0287654321/);
});

test('khách bị khóa: đã đánh dấu nhắc nhưng không có thông báo/email', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const c = w.customers[0];
  const id = await w.book(c);
  w.state.users.find((u) => u.id === c.user.id).status = 'disabled';
  const r = await w.svc.sendDueReminders();
  assert.equal(r.reminded, 1);
  await settle();
  assert.equal(w.inbox(c).length, 0);
  assert.equal(w.sent.length, 0);
  assert.ok(w.raw(id).reminderSentAt);
});

test('email lỗi (từ chối hoặc ném đồng bộ) không ảnh hưởng nhắc và thông báo trong ứng dụng', async (t) => {
  for (const mailer of [{ async send() { throw new Error('smtp'); } }, { send() { throw new Error('sync'); } }]) {
    const w = await world({ mailer });
    t.after(() => w.app.close());
    const id = await w.book(w.customers[0]);
    const r = await w.svc.sendDueReminders();
    await settle();
    assert.equal(r.reminded, 1);
    assert.equal(w.inbox(w.customers[0]).length, 1);
    assert.ok(w.raw(id).reminderSentAt);
  }
});

test('hủy ngay sau khi chiếm cờ: không phát nhắc cho lịch đã hủy', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const id = await w.book(w.customers[0]);
  const orig = w.app.models.bookings.claimReminderOne;
  w.app.models.bookings.claimReminderOne = async (...a) => { const r = await orig.apply(w.app.models.bookings, a); w.raw(id).status = 'cancelled'; return r; };
  await w.svc.sendDueReminders();
  await settle();
  assert.equal(w.state.notifications.filter((n) => n.type === 'booking.reminder').length, 0);
  assert.equal(w.sent.length, 0);
});

test('chạy song song hai lần: mỗi lịch đúng một thông báo/email; limit được tôn trọng; lỗi một lịch không chặn lịch khác', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  for (const c of w.customers) await w.book(c);
  await Promise.all([w.svc.sendDueReminders(), w.svc.sendDueReminders()]);
  await settle();
  for (const c of w.customers) assert.equal(w.inbox(c).length, 1);
  assert.equal(w.sent.length, 3);

  const w2 = await world();
  t.after(() => w2.app.close());
  for (const c of w2.customers) await w2.book(c);
  assert.equal((await w2.svc.sendDueReminders({ limit: 1 })).checked, 1);
  assert.equal((await w2.svc.sendDueReminders({ limit: 1 })).checked, 1);

  const w3 = await world();
  t.after(() => w3.app.close());
  for (const c of w3.customers) await w3.book(c);
  const orig = w3.app.models.bookings.claimReminderOne;
  let first = true;
  w3.app.models.bookings.claimReminderOne = async (...a) => { if (first) { first = false; throw new Error('boom'); } return orig.apply(w3.app.models.bookings, a); };
  const r = await w3.svc.sendDueReminders();
  assert.deepEqual(r, { checked: 3, reminded: 2, skipped: 1 });
  assert.equal(w3.warns.length, 1);
  assert.ok(!JSON.stringify(w3.warns).includes('boom'), 'log không chứa thông điệp lỗi gốc');
});

test('service không có notifier/mailer (cấu hình cũ): vẫn chiếm cờ, không ném lỗi', async (t) => {
  const w = await world({ withMail: false });
  t.after(() => w.app.close());
  const bare = createBookingService({ models: w.app.models, config: w.app.config, clock: w.clock });
  await w.book(w.customers[0]);
  assert.equal((await bare.sendDueReminders()).reminded, 1);
});

test('DTO khách có provider.phone (chỉ số công khai của cơ sở); trống -> null; không lộ số cá nhân', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const [c1, c2] = w.customers;
  await w.book(c1);
  await w.book(c2, { serviceId: 'rsv-np' });
  const l1 = await w.app.call('GET', '/bookings', { token: c1.token });
  const items = (r) => r.data.items || r.data;
  assert.equal(items(l1)[0].provider.phone, PHONE);
  const l2 = await w.app.call('GET', '/bookings', { token: c2.token });
  assert.equal(items(l2)[0].provider.phone, null);
  const blob = JSON.stringify([l1.body, l2.body]);
  for (const u of [w.prov, w.vet]) assert.ok(!blob.includes(u.phone), 'không lộ số của nhân sự');
});

test('409 cancel_window và transfer_too_late kèm data.providerPhone; transfer-options chỉ kèm khi sát giờ', async (t) => {
  const w = await world();
  t.after(() => w.app.close());
  const [c1, c2] = w.customers;
  const id = await w.book(c1, { date: '2026-06-15', time: '11:30' }); // còn 90 phút < 120
  const cancel = await w.app.call('PATCH', `/bookings/${id}/cancel`, { token: c1.token, body: {} });
  assert.equal(cancel.status, 409);
  assert.equal(cancel.body.code || (cancel.body.errors && cancel.body.errors.code) || cancel.body.error?.code || 'cancel_window', 'cancel_window');
  assert.deepEqual(cancel.data, { providerPhone: PHONE });
  const xfer = await w.app.call('POST', `/bookings/${id}/transfer-branch`, { token: c1.token, body: { serviceId: 'rsv-b1', date: '2026-06-17', time: '14:00' } });
  assert.equal(xfer.status, 409);
  assert.deepEqual(xfer.data, { providerPhone: PHONE });
  const o = await w.app.call('GET', `/bookings/${id}/transfer-options`, { token: c1.token });
  assert.equal(o.data.reason, 'too_late');
  assert.equal(o.data.providerPhone, PHONE);
  // Lịch còn xa: options không có providerPhone
  const far = await w.book(c2, { date: '2026-06-20', time: '09:00' });
  const o2 = await w.app.call('GET', `/bookings/${far}/transfer-options`, { token: c2.token });
  assert.equal(o2.data.transferable, true);
  assert.ok(!('providerPhone' in o2.data));
  // Cơ sở không có số -> null
  const np = await w.book(w.customers[2], { serviceId: 'rsv-np', date: '2026-06-15', time: '11:30' });
  const c3 = await w.app.call('PATCH', `/bookings/${np}/cancel`, { token: w.customers[2].token, body: {} });
  assert.equal(c3.status, 409);
  assert.deepEqual(c3.data, { providerPhone: null });
});
