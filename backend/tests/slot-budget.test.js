'use strict';

// SLOT-A — hàm thuần ngân sách phút, cấu hình slotMinutes, thời lượng trong CRUD dịch vụ (DB giả).
// Hành vi đặt lịch KHÔNG đổi ở SLOT-A: các test cũ giữ nguyên là bằng chứng.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { slotBudget, fits, remaining, sumActiveMinutes, computeEtas, addMinutesHHmm } = require('../src/utils/slot-budget');
const { slotEnd, TIME_SLOTS } = require('../src/utils/time-slots');
const { loadConfig } = require('../src/config');
const { validateServiceInput, SERVICE_LIMITS } = require('../src/utils/validators');
const { startTestApp } = require('./helpers/harness');

const bk = (bookingId, durationMinutes, createdAt, status = 'pending') => ({ bookingId, durationMinutes, createdAt, status });
const T0 = '2026-06-10T01:00:00.000Z';
const at = (sec) => new Date(Date.parse(T0) + sec * 1000).toISOString();

// ---------------------------------------------------------------------------------------------------------------
test('slotBudget: slotMinutes × capacity; tham số sai → TypeError', () => {
  assert.equal(slotBudget({ slotMinutes: 90, capacity: 1 }), 90);
  assert.equal(slotBudget({ slotMinutes: 90, capacity: 2 }), 180, 'capacity=2 → ngân sách 180');
  assert.equal(slotBudget({ slotMinutes: 15, capacity: 50 }), 750);
  for (const bad of [{ slotMinutes: 0, capacity: 1 }, { slotMinutes: 90, capacity: 0 }, { slotMinutes: 90.5, capacity: 1 }, { slotMinutes: 90 }]) {
    assert.throws(() => slotBudget(bad), TypeError, JSON.stringify(bad));
  }
});

test('fits / remaining: bảng biên', () => {
  const B = 90;
  assert.equal(fits({ usedMinutes: 0, durationMinutes: 90, budgetMinutes: B }), true, 'đúng đầy 90/90');
  assert.equal(fits({ usedMinutes: 45, durationMinutes: 45, budgetMinutes: B }), true, '45+45 vừa');
  assert.equal(fits({ usedMinutes: 45, durationMinutes: 50, budgetMinutes: B }), false, '45+50 vượt');
  assert.equal(fits({ usedMinutes: 60, durationMinutes: 30, budgetMinutes: B }), true, '30+30+30 vừa');
  assert.equal(fits({ usedMinutes: 90, durationMinutes: 30, budgetMinutes: B }), false, 'lịch thứ tư 30 vượt');
  assert.equal(fits({ usedMinutes: 45 + 30, durationMinutes: 30, budgetMinutes: B }), false, 'khám 45 + tắm 30 = 75 rồi thêm 30 vượt');
  assert.equal(fits({ usedMinutes: 0, durationMinutes: 5, budgetMinutes: B }), true, 'thời lượng 5');
  assert.equal(fits({ usedMinutes: 85, durationMinutes: 5, budgetMinutes: B }), true, '85 + 5 đúng đầy');
  assert.equal(fits({ usedMinutes: 86, durationMinutes: 5, budgetMinutes: B }), false);
  assert.equal(fits({ usedMinutes: 90, durationMinutes: 90, budgetMinutes: 180 }), true, 'capacity=2: ngân sách 180');
  assert.equal(fits({ usedMinutes: 100, durationMinutes: 90, budgetMinutes: 180 }), false);
  assert.equal(fits({ usedMinutes: -1, durationMinutes: 30, budgetMinutes: B }), false, 'đầu vào sai → false');
  assert.equal(fits({ usedMinutes: 0, durationMinutes: 0, budgetMinutes: B }), false);
  assert.equal(fits({ usedMinutes: 'x', durationMinutes: 30, budgetMinutes: B }), false);
  assert.equal(remaining({ usedMinutes: 30, budgetMinutes: 90 }), 60);
  assert.equal(remaining({ usedMinutes: 90, budgetMinutes: 90 }), 0);
  assert.equal(remaining({ usedMinutes: 120, budgetMinutes: 90 }), 0, 'không âm');
  assert.equal(remaining({ usedMinutes: 'x', budgetMinutes: 90 }), 0);
});

test('sumActiveMinutes chỉ cộng pending/confirmed/completed', () => {
  const list = [bk('a', 45, at(0), 'pending'), bk('b', 30, at(1), 'confirmed'), bk('c', 30, at(2), 'completed'), bk('d', 90, at(3), 'cancelled'), bk('e', 90, at(4), 'no_show')];
  assert.equal(sumActiveMinutes(list), 105);
  assert.equal(sumActiveMinutes([]), 0);
  assert.equal(sumActiveMinutes(undefined), 0);
});

test('addMinutesHHmm', () => {
  assert.equal(addMinutesHHmm('07:00', 45), '07:45');
  assert.equal(addMinutesHHmm('10:00', 90), '11:30');
  assert.equal(addMinutesHHmm('17:00', 90), '18:30');
  assert.equal(addMinutesHHmm('23:30', 30), null, 'qua nửa đêm → null');
  assert.equal(addMinutesHHmm('xx', 5), null);
});

test('computeEtas: thứ tự đặt, hủy giữa chừng dời sớm, cùng giây phân giải bằng BookingId', () => {
  // Khung 07:00: 45 → ETA 07:00; 30 → ETA 07:45
  let etas = computeEtas([bk('b1', 45, at(0)), bk('b2', 30, at(10))], '07:00');
  assert.deepEqual(etas, { b1: '07:00', b2: '07:45' });
  // Hủy lịch đầu → lịch sau dời sớm về 07:00, lịch hủy = null
  etas = computeEtas([bk('b1', 45, at(0), 'cancelled'), bk('b2', 30, at(10))], '07:00');
  assert.deepEqual(etas, { b1: null, b2: '07:00' });
  // no_show cũng không chiếm; completed vẫn chiếm
  etas = computeEtas([bk('b1', 45, at(0), 'no_show'), bk('b2', 30, at(10), 'completed'), bk('b3', 30, at(20), 'confirmed')], '08:30');
  assert.deepEqual(etas, { b1: null, b2: '08:30', b3: '09:00' });
  // Thứ tự đầu vào không ảnh hưởng (xếp theo createdAt)
  etas = computeEtas([bk('late', 30, at(50)), bk('early', 45, at(5))], '14:00');
  assert.deepEqual(etas, { early: '14:00', late: '14:45' });
  // Hai lịch cùng giây → phân giải bằng BookingId tăng dần
  etas = computeEtas([bk('zzz', 30, at(7)), bk('aaa', 45, at(7))], '10:00');
  assert.deepEqual(etas, { aaa: '10:00', zzz: '10:45' });
  // Chấp nhận Date lẫn chuỗi ISO
  etas = computeEtas([bk('x', 30, new Date(at(1))), bk('y', 30, at(2))], '15:30');
  assert.deepEqual(etas, { x: '15:30', y: '16:00' });
  // Rỗng / không có
  assert.deepEqual(computeEtas([], '07:00'), {});
  assert.deepEqual(computeEtas(undefined, '07:00'), {});
});

test('computeEtas: tổng ≤ ngân sách thì ETA + thời lượng của chính nó không vượt slotEnd (mọi khung, thời lượng 5 và 90)', () => {
  for (const slot of TIME_SLOTS) {
    for (const durations of [[90], [5], [30, 30, 30], [45, 45], [45, 30, 15], [5, 5, 5, 5, 70]]) {
      assert.ok(durations.reduce((a, b) => a + b, 0) <= 90);
      const list = durations.map((d, i) => bk(`k${i}`, d, at(i)));
      const etas = computeEtas(list, slot);
      list.forEach((b) => {
        assert.ok(etas[b.bookingId], `${slot} ${b.bookingId}`);
        const end = addMinutesHHmm(etas[b.bookingId], b.durationMinutes);
        assert.ok(end <= slotEnd(slot), `${slot}: ${etas[b.bookingId]} + ${b.durationMinutes} = ${end} > ${slotEnd(slot)}`);
      });
    }
  }
  // capacity=2 là HAI làn độc lập mỗi làn 90: hàm thuần nhận danh sách của MỘT làn nên mỗi làn tự bắt đầu từ giờ mở khung.
  assert.deepEqual(computeEtas([bk('l1', 90, at(0))], '07:00'), { l1: '07:00' });
});

// ---------------------------------------------------------------------------------------------------------------
test('config.booking.slotMinutes: mặc định 90, biên 15–90, sai → lỗi cấu hình', () => {
  assert.equal(loadConfig({}).booking.slotMinutes, 90);
  assert.equal(loadConfig({ BOOKING_SLOT_MINUTES: '15' }).booking.slotMinutes, 15);
  assert.equal(loadConfig({ BOOKING_SLOT_MINUTES: '45' }).booking.slotMinutes, 45);
  assert.equal(loadConfig({ BOOKING_SLOT_MINUTES: '90' }).booking.slotMinutes, 90);
  assert.equal(loadConfig({ BOOKING_SLOT_MINUTES: '' }).booking.slotMinutes, 90, 'trống → mặc định');
  for (const v of ['14', '91', '0', '-5', '1.5', 'abc', '100']) {
    assert.throws(() => loadConfig({ BOOKING_SLOT_MINUTES: v }), /BOOKING_SLOT_MINUTES phải là số nguyên từ 15 đến 90/, v);
  }
  const env = fs.readFileSync(path.join(__dirname, '../.env.example'), 'utf8');
  assert.match(env, /^BOOKING_SLOT_MINUTES=90\b/m);
});

// ---------------------------------------------------------------------------------------------------------------
test('validateServiceInput.durationMinutes: bảng biên', () => {
  const base = { name: 'Khám tổng quát', category: 'medical', priceVnd: 100000, unit: 'lượt' };
  const run = (d, isUpdate = false) => validateServiceInput(d === undefined ? base : { ...base, durationMinutes: d }, isUpdate);
  assert.equal(run(undefined).value.durationMinutes, 30, 'thiếu khi tạo → 30');
  assert.equal(validateServiceInput({}, true).value.durationMinutes, undefined, 'thiếu khi sửa → không đổi');
  assert.equal(SERVICE_LIMITS.durationDefault, 30);
  for (const ok of [5, 30, 45, 90, '45']) assert.deepEqual(run(ok).errors, {}, String(ok));
  assert.equal(run('45').value.durationMinutes, 45);
  for (const bad of [4, 95, 33, 0, -5, 5.5, 'abc', '', ' ', null, true, NaN, Infinity, 100]) {
    assert.ok(run(bad).errors.durationMinutes, `phải bị từ chối: ${String(bad)}`);
  }
  assert.ok(validateServiceInput({ durationMinutes: 33 }, true).errors.durationMinutes, 'sửa: 33 bị từ chối');
});

// ---------------------------------------------------------------------------------------------------------------
async function setup() {
  const app = await startTestApp();
  const { call } = app;
  const { state } = app.testHelpers;
  const pw = bcrypt.hashSync('matkhau123', 4);
  state.providers.push({ id: 'dur-fac', name: 'Cơ sở Duration', area: 'Q1', type: 'clinic', isSample: false, isActive: true });
  const id = crypto.randomUUID();
  await app.testHelpers.addStaff('provider', { id, email: 'dur-prov@clinic.vn', phone: '0977000002', fullName: 'Chủ Duration', passwordHash: pw });
  const u = state.users.find((x) => x.id === id);
  u.providerId = 'dur-fac';
  u.status = 'active';
  const login = await call('POST', '/auth/login', { body: { identifier: 'dur-prov@clinic.vn', password: 'matkhau123' } });
  return { app, call, state, token: login.data.token };
}

test('CRUD dịch vụ có durationMinutes: tạo (mặc định 30), tạo với 45, sửa, audit changedFields, từ chối giá trị sai', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const post = (body) => w.call('POST', '/provider/services', { token: w.token, body: { category: 'grooming', priceVnd: 200000, unit: 'lượt', ...body } });

  const def = await post({ name: 'Tắm gội cơ bản' });
  assert.equal(def.status, 201, JSON.stringify(def.body));
  assert.equal(def.data.durationMinutes, 30, 'thiếu → 30');

  const med = await post({ name: 'Khám lâm sàng', category: 'medical', durationMinutes: 45, slotCapacity: 2 });
  assert.equal(med.status, 201, JSON.stringify(med.body));
  assert.equal(med.data.durationMinutes, 45);
  assert.equal(w.state.services.find((s) => s.id === med.data.id).durationMinutes, 45, 'lưu đúng vào model');

  for (const bad of [4, 95, 33, 'abc']) {
    const r = await post({ name: `Dịch vụ lỗi ${String(bad)}`, durationMinutes: bad });
    assert.equal(r.status, 422, String(bad));
    assert.ok(r.body.errors.durationMinutes, String(bad));
  }

  // Sửa thời lượng → lưu, ghi changedFields; sửa cùng giá trị → không đổi, không audit mới
  const countAudit = () => w.state.auditLogs.length;
  const upd = await w.call('PUT', `/provider/services/${med.data.id}`, { token: w.token, body: { durationMinutes: 60 } });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.equal(upd.data.durationMinutes, 60);
  assert.equal(w.state.services.find((s) => s.id === med.data.id).durationMinutes, 60);
  const last = w.state.auditLogs.filter((l) => l.action === 'service_updated').pop();
  assert.ok(last, 'có audit service_updated');
  assert.deepEqual(JSON.parse(last.detail).changedFields, ['durationMinutes']);
  const before = countAudit();
  const same = await w.call('PUT', `/provider/services/${med.data.id}`, { token: w.token, body: { durationMinutes: 60 } });
  assert.equal(same.status, 200);
  assert.equal(same.data.durationMinutes, 60);
  assert.equal(countAudit(), before, 'không đổi → không ghi audit');
  const badUpd = await w.call('PUT', `/provider/services/${med.data.id}`, { token: w.token, body: { durationMinutes: 33 } });
  assert.equal(badUpd.status, 422);

  // Danh sách của cơ sở trả durationMinutes
  const list = await w.call('GET', '/provider/services', { token: w.token });
  assert.ok(list.data.services.every((s) => Number.isInteger(s.durationMinutes)));

  // Audit tạo: có tên trường durationMinutes
  const created = w.state.auditLogs.filter((l) => l.action === 'service_created').pop();
  assert.ok(created, 'có audit service_created');
  assert.ok(JSON.parse(created.detail).fields.includes('durationMinutes'));
});

test('DTO công khai của dịch vụ: có durationMinutes, KHÔNG lộ slotCapacity', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const list = await app.call('GET', '/services');
  assert.equal(list.status, 200);
  assert.ok(list.data.length > 0);
  for (const s of list.data) {
    assert.ok(Number.isInteger(s.durationMinutes), s.id);
    assert.equal(Object.prototype.hasOwnProperty.call(s, 'slotCapacity'), false, s.id);
  }
  const one = await app.call('GET', '/services/medical-general');
  assert.equal(one.status, 200);
  assert.equal(one.data.durationMinutes, 45);
  assert.equal(Object.prototype.hasOwnProperty.call(one.data, 'slotCapacity'), false);
});

// ---------------------------------------------------------------------------------------------------------------
test('migration 028: hash, DDL idempotent từng batch GO, ASCII, không bỏ UX_Bookings_Vet_GlobalSlot', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../../database/migrations/028_Service_Duration.sql'), 'utf8');
  assert.ok(!/[^\x00-\x7F]/.test(sql), 'ASCII');
  assert.match(sql, /COL_LENGTH\('dbo\.Services', 'DurationMinutes'\) IS NULL/);
  assert.match(sql, /COL_LENGTH\('dbo\.Bookings', 'DurationMinutes'\) IS NULL/);
  assert.match(sql, /DF_Services_DurationMinutes DEFAULT 30/);
  assert.match(sql, /DF_Bookings_DurationMinutes DEFAULT 30/);
  assert.equal((sql.match(/DurationMinutes BETWEEN 5 AND 90 AND DurationMinutes % 5 = 0/g) || []).length, 2);
  assert.match(sql, /IX_Bookings_Slot_Service[\s\S]*?\(ProviderId, ServiceId, BookingDate, BookingTime\)\s+INCLUDE \(DurationMinutes, Status, CreatedAt\)/);
  assert.match(sql, /IX_Bookings_Slot_Vet[\s\S]*?\(VetId, BookingDate, BookingTime\)\s+INCLUDE \(DurationMinutes, Status, CreatedAt\)\s+WHERE VetId IS NOT NULL/);
  assert.ok(sql.includes('SET QUOTED_IDENTIFIER ON;'));
  assert.ok(!/DROP INDEX\s+UX_Bookings_Vet_GlobalSlot/i.test(sql), 'KHÔNG bỏ UX_Bookings_Vet_GlobalSlot');
  // mỗi lệnh ALTER/CREATE nằm trong batch riêng: giữa hai lần GO chỉ có tối đa một lệnh DDL chính
  for (const batch of sql.split(/^GO\s*$/m)) {
    const ddl = (batch.match(/^\s*(ALTER TABLE|CREATE NONCLUSTERED INDEX)\b/gm) || []).length;
    assert.ok(ddl <= 1, `batch có ${ddl} lệnh DDL:\n${batch.slice(0, 120)}`);
  }
});
