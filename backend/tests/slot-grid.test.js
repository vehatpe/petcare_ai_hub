'use strict';

// SLOT-0 — lưới 6 khung × 90 phút, ánh xạ lịch cũ, quy tắc lịch cũ và gỡ nhóm cấp cứu (DB giả).
// Đường SQL thật của migration 026/027 chỉ kiểm tĩnh ở đây (đối chiếu văn bản); chạy thật là việc của smoke (chủ dự án).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const {
  TIME_SLOTS, SLOT_LENGTH_MINUTES, LEGACY_SLOT_TIMES, LEGACY_SLOT_MAP, slotEnd, mapLegacySlots, isValidSlot
} = require('../src/utils/time-slots');
const { PROVIDER_TYPES, SERVICE_CATEGORIES, validateServiceInput } = require('../src/utils/validators');
const { VET_CATEGORIES } = require('../src/utils/vet-availability');
const { startTestApp } = require('./helpers/harness');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

// ---------------------------------------------------------------------------------------------------------------
test('SLOT-0 lưới: 6 khung × 90 phút, sáng 07:00-11:30 và chiều 14:00-18:30', () => {
  assert.deepEqual([...TIME_SLOTS], ['07:00', '08:30', '10:00', '14:00', '15:30', '17:00']);
  assert.equal(SLOT_LENGTH_MINUTES, 90);
  for (let i = 1; i < TIME_SLOTS.length; i += 1) {
    const gap = toMin(TIME_SLOTS[i]) - toMin(TIME_SLOTS[i - 1]);
    assert.ok(gap === 90 || TIME_SLOTS[i] === '14:00', `${TIME_SLOTS[i - 1]} → ${TIME_SLOTS[i]} cách ${gap} phút`);
  }
  assert.equal(slotEnd('10:00'), '11:30');
  assert.equal(slotEnd('17:00'), '18:30');
  assert.ok(toMin(slotEnd('10:00')) <= toMin('14:00'));
  assert.ok(toMin(slotEnd('17:00')) <= toMin('18:30'));
  assert.equal(slotEnd('09:30'), null, 'giờ cũ không thuộc lưới mới');
  assert.ok(Object.isFrozen(TIME_SLOTS));
  assert.deepEqual([...LEGACY_SLOT_TIMES], ['08:30', '09:30', '10:30', '14:00', '15:30', '16:30', '18:00', '19:30']);
  for (const old of ['09:30', '10:30', '16:30', '18:00', '19:30']) assert.equal(isValidSlot(old), false, old);
});

// ---------------------------------------------------------------------------------------------------------------
test('SLOT-0 mapLegacySlots: bảng biên', () => {
  assert.deepEqual(mapLegacySlots([]), [], 'tập rỗng');
  assert.deepEqual(mapLegacySlots(undefined), [], 'undefined');
  assert.deepEqual(mapLegacySlots(['08:30']), ['07:00', '08:30'], 'chỉ 08:30');
  assert.deepEqual(mapLegacySlots(['19:30']), [], 'chỉ 19:30 → mất');
  assert.deepEqual(mapLegacySlots(LEGACY_SLOT_TIMES), [...TIME_SLOTS], 'cả 8 khung → cả 6 khung');
  assert.deepEqual(mapLegacySlots(['14:00', '15:30', '16:30', '18:00', '19:30']), ['14:00', '15:30', '17:00'], 'chỉ chiều');
  assert.deepEqual(mapLegacySlots(['09:30']), ['08:30', '10:00']);
  assert.deepEqual(mapLegacySlots(['10:30']), ['10:00']);
  assert.deepEqual(mapLegacySlots(['16:30']), ['15:30', '17:00']);
  assert.deepEqual(mapLegacySlots(['18:00']), ['17:00']);
  assert.deepEqual(mapLegacySlots(['14:00']), ['14:00']);
  assert.deepEqual(mapLegacySlots(['xx', '07:00', '17:00']), [], 'giá trị ngoài lưới cũ bị bỏ qua (07:00/17:00 không thuộc lưới cũ)');
  assert.deepEqual(mapLegacySlots(new Set(['10:30', '10:30', '08:30'])), ['07:00', '08:30', '10:00'], 'nhận Set, không trùng, đúng thứ tự lưới');
  // Đóng một khung cũ → đóng đúng các khung mới tương ứng
  assert.deepEqual(mapLegacySlots(['09:30']), TIME_SLOTS.filter((t) => LEGACY_SLOT_MAP[t].includes('09:30')));
  // Mọi khung cũ (trừ 19:30) có ít nhất một khung mới; mọi khung mới có ít nhất một khung cũ
  for (const old of LEGACY_SLOT_TIMES) {
    if (old === '19:30') continue;
    assert.ok(mapLegacySlots([old]).length >= 1, old);
  }
  for (const nt of TIME_SLOTS) assert.ok(LEGACY_SLOT_MAP[nt].length >= 1, nt);
});

// ---------------------------------------------------------------------------------------------------------------
test('SLOT-0 migration 026 khớp LEGACY_SLOT_MAP và TIME_SLOTS; 027 không còn emergency trong CHECK mới', () => {
  const sql = read('database/migrations/026_Slot_Grid_90.sql');
  const expectedPairs = Object.entries(LEGACY_SLOT_MAP).flatMap(([nt, olds]) => olds.map((o) => `${nt}|${o}`)).sort();
  const blocks = sql.match(/\(VALUES [^;]*?\) AS m\(NewTime, OldTime\)/g) || [];
  assert.equal(blocks.length, 4, 'bốn bảng đều dùng bảng ánh xạ');
  for (const b of blocks) {
    const pairs = [...b.matchAll(/\('(\d\d:\d\d)','(\d\d:\d\d)'\)/g)].map((m) => `${m[1]}|${m[2]}`).sort();
    assert.deepEqual(pairs, expectedPairs);
  }
  const cks = [...sql.matchAll(/ADD CONSTRAINT (CK_\w+_SlotTime6) CHECK \(SlotTime IN \(([^)]*)\)\)/g)];
  assert.deepEqual(cks.map((m) => m[1]).sort(), ['CK_ProviderDayOffSlots_SlotTime6', 'CK_ProviderSchedules_SlotTime6', 'CK_VetAbsenceSlots_SlotTime6', 'CK_VetSchedules_SlotTime6']);
  for (const m of cks) assert.deepEqual(m[2].split(',').map((x) => x.replace(/'/g, '').trim()), [...TIME_SLOTS]);
  // Bảo vệ chạy lại: mỗi bảng chỉ chạy khi ràng buộc mới chưa tồn tại, trong MỘT transaction
  assert.equal((sql.match(/NOT EXISTS \(SELECT 1 FROM sys\.check_constraints WHERE name = 'CK_\w+_SlotTime6'/g) || []).length, 4);
  assert.equal((sql.match(/BEGIN TRAN;/g) || []).length, 4);
  assert.equal((sql.match(/COMMIT;/g) || []).length, 4);
  assert.ok(/DROP CONSTRAINT CK_VetSchedules_SlotTime;/.test(sql), 'bỏ CK 8 giờ cũ của Vet_Schedules');
  assert.ok(sql.indexOf('DROP CONSTRAINT CK_VetSchedules_SlotTime;') < sql.indexOf('INSERT INTO dbo.Vet_Schedules'), 'bỏ CK cũ TRƯỚC khi chèn giờ mới');
  assert.ok(!/[^\x00-\x7F]/.test(sql), 'migration giữ ASCII');

  const rm = read('database/migrations/027_Remove_Emergency.sql');
  assert.ok(!/[^\x00-\x7F]/.test(rm), 'migration giữ ASCII');
  for (const ck of rm.match(/ADD CONSTRAINT CK_\w+ CHECK \([^;]*\);/g) || []) assert.ok(!ck.includes('emergency'), ck);
  assert.equal((rm.match(/ADD CONSTRAINT CK_/g) || []).length, 3);
  assert.ok(rm.includes("SET Type = 'clinic'") && rm.includes("SET OrgType = 'clinic'") && rm.includes("Category = 'medical'"));
});

// ---------------------------------------------------------------------------------------------------------------
test('SLOT-0 hợp đồng đồng bộ: lưới frontend (config/time-slots.js) = lưới backend', () => {
  const code = read('frontend/js/config/time-slots.js');
  const win = {};
  vm.runInNewContext(code, { window: win });
  const F = win.TimeSlots;
  assert.ok(F, 'window.TimeSlots tồn tại');
  assert.deepEqual([...F.TIME_SLOTS], [...TIME_SLOTS]);
  assert.equal(F.SLOT_LENGTH_MINUTES, SLOT_LENGTH_MINUTES);
  for (const t of TIME_SLOTS) {
    assert.equal(F.slotEnd(t), slotEnd(t), `slotEnd ${t}`);
    assert.equal(F.periodOf(t), toMin(t) < 12 * 60 ? 'morning' : 'afternoon');
  }
  assert.equal(F.slotEnd('09:30'), '');
  assert.deepEqual([...F.slotsOfPeriod('morning')], ['07:00', '08:30', '10:00']);
  assert.deepEqual([...F.slotsOfPeriod('afternoon')], ['14:00', '15:30', '17:00']);
  assert.equal(F.periodLabel('07:00'), 'Sáng');
  assert.equal(F.periodLabel('17:00'), 'Chiều');
});

// ---------------------------------------------------------------------------------------------------------------
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); } else if (/\.(js|html|css)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('SLOT-0 không còn giờ cũ trong backend/src và frontend (trừ LEGACY_SLOT_TIMES), không còn emergency', () => {
  const OLD_ONLY = /(?<![\d:])(09:30|10:30|16:30|18:00|19:30)(?![\d:])/;
  for (const file of [...walk(path.join(ROOT, 'backend/src')), ...walk(path.join(ROOT, 'frontend'))]) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const txt = fs.readFileSync(file, 'utf8');
    if (rel !== 'backend/src/utils/time-slots.js') {
      for (const line of txt.split('\n')) assert.ok(!OLD_ONLY.test(line), `${rel}: giờ cũ trong "${line.trim().slice(0, 80)}"`);
    }
    assert.ok(!/emergency/i.test(txt), `${rel}: còn "emergency"`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
test('SLOT-0 emergency bị từ chối ở mọi validator', () => {
  assert.deepEqual([...PROVIDER_TYPES], ['clinic', 'spa', 'hotel']);
  assert.deepEqual([...VET_CATEGORIES], ['medical']);
  const ok = { name: 'Khám', category: 'medical', priceVnd: 100000, unit: 'lượt', slotCapacity: 2 };
  assert.deepEqual(SERVICE_CATEGORIES.map((c) => c.id), ['medical', 'grooming', 'hotel']);
  assert.deepEqual(validateServiceInput(ok).errors, {}, 'baseline hợp lệ');
  const bad = validateServiceInput({ ...ok, category: 'emergency' });
  assert.ok(bad.errors.category, 'danh mục emergency bị từ chối');
  assert.ok(!bad.errors.category.includes('emergency'), 'thông báo không nhắc emergency');
});

// ---------------------------------------------------------------------------------------------------------------
async function setup() {
  const app = await startTestApp(); // 2026-06-10 10:00 giờ VN
  const { call } = app;
  const { state } = app.testHelpers;
  const pw = bcrypt.hashSync('matkhau123', 4);
  state.providers.push({ id: 'sg-fac', name: 'Cơ sở SG', area: 'Q1', type: 'clinic', isSample: false, isActive: true });
  state.services.push({
    id: 'sg-med', providerId: 'sg-fac', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám SG', priceVnd: 100000,
    unit: 'lượt', slotCapacity: 5, isSample: false, isActive: true, active: true
  });
  const id = crypto.randomUUID();
  await app.testHelpers.addStaff('provider', { id, email: 'sg-prov@clinic.vn', phone: '0977000001', fullName: 'Chủ SG', passwordHash: pw });
  const u = state.users.find((x) => x.id === id);
  u.providerId = 'sg-fac';
  u.status = 'active';
  const login = await call('POST', '/auth/login', { body: { identifier: 'sg-prov@clinic.vn', password: 'matkhau123' } });
  const prov = { token: login.data.token };
  const cust = await app.registerCustomer({ phone: '0909555001' });
  const pet = await app.createPet(cust.token, { name: 'Milu' });
  const book = (over = {}) => call('POST', '/bookings', { token: cust.token, body: { petId: pet.id, serviceId: 'sg-med', date: '2026-06-20', time: '14:00', ...over } });
  const row = (bid) => state.bookings.find((b) => b.id === bid);
  return { app, call, state, prov, cust, pet, book, row };
}

test('SLOT-0 slots trả đúng 6 khung; đặt lịch mới chỉ nhận 6 khung, giờ cũ → 422', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const s = await w.call('GET', '/services/sg-med/slots?date=2026-06-20');
  assert.equal(s.status, 200);
  assert.deepEqual(s.data.map((x) => x.time), [...TIME_SLOTS]);
  for (const time of TIME_SLOTS) {
    const r = await w.book({ time, date: `2026-06-${21 + TIME_SLOTS.indexOf(time)}` });
    assert.equal(r.status, 201, `${time}: ${JSON.stringify(r.body)}`);
  }
  for (const time of ['09:30', '10:30', '16:30', '18:00', '19:30']) {
    const r = await w.book({ time, date: '2026-06-28' });
    assert.equal(r.status, 422, time);
    assert.ok(r.body.errors.time, time);
  }
});

test('SLOT-0 lịch làm việc cơ sở chỉ nhận 6 khung (giờ cũ → 422)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const okPut = await w.call('PUT', '/provider/schedule', { token: w.prov.token, body: { custom: true, weekly: [{ weekday: 1, slots: ['07:00', '17:00'] }] } });
  assert.equal(okPut.status, 200, JSON.stringify(okPut.body));
  assert.deepEqual(okPut.data.slotTimes, [...TIME_SLOTS]);
  for (const bad of ['09:30', '19:30']) {
    const r = await w.call('PUT', '/provider/schedule', { token: w.prov.token, body: { custom: true, weekly: [{ weekday: 1, slots: [bad] }] } });
    assert.equal(r.status, 422, bad);
  }
});

test('SLOT-0 lịch cũ ở giờ cũ vẫn xác nhận / hủy / hoàn tất / vắng mặt được (không kiểm lưới mới)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const mkLegacy = async (date, time) => {
    const b = await w.book({ date, time: '14:00' });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    w.row(b.data.id).time = time; // lịch đặt trước SLOT-0 (dữ liệu cũ)
    return b.data.id;
  };

  // xác nhận + khách hủy lịch ở giờ cũ (xa > 24h)
  const a = await mkLegacy('2026-06-25', '19:30');
  assert.equal((await w.call('PATCH', `/bookings/${a}/confirm`, { token: w.prov.token })).status, 200);
  const c = await w.call('PATCH', `/bookings/${a}/cancel`, { token: w.cust.token, body: {} });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(w.row(a).status, 'cancelled');

  // đọc lại ở danh sách khách: giờ cũ hiển thị nguyên vẹn
  const list = await w.call('GET', '/bookings?limit=50', { token: w.cust.token });
  assert.ok(list.data.items.some((x) => x.id === a && x.time === '19:30'));

  // hoàn tất lịch ở giờ cũ đã qua
  const d = await mkLegacy('2026-06-25', '18:00');
  assert.equal((await w.call('PATCH', `/bookings/${d}/confirm`, { token: w.prov.token })).status, 200);
  w.row(d).date = '2026-06-09';
  w.app.testHelpers.addClinicalRecord(d);
  const done = await w.call('PATCH', `/bookings/${d}/complete`, { token: w.prov.token });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(w.row(d).status, 'completed');

  // vắng mặt lịch ở giờ cũ đã qua
  const e = await mkLegacy('2026-06-26', '16:30');
  assert.equal((await w.call('PATCH', `/bookings/${e}/confirm`, { token: w.prov.token })).status, 200);
  w.row(e).date = '2026-06-09';
  const ns = await w.call('PATCH', `/bookings/${e}/no-show`, { token: w.prov.token });
  assert.equal(ns.status, 200, JSON.stringify(ns.body));
  assert.equal(w.row(e).status, 'no_show');
});

test('SLOT-0 đăng ký cơ sở loại emergency và tạo dịch vụ emergency → 422', async (t) => {
  const app = await startTestApp();
  t.after(app.close);
  const reg = await app.call('POST', '/auth/register', {
    body: { role: 'provider', fullName: 'Chủ Cấp Cứu', email: 'cc@clinic.vn', phone: '0918111222', password: 'Password123!', orgName: 'CC 24/7', orgType: 'emergency', orgArea: 'Q1', licenseNo: 'GP-CC', taxCode: '0313345699' }
  });
  assert.equal(reg.status, 422);
  assert.ok(reg.body.errors.orgType);
  const okReg = await app.call('POST', '/auth/register', {
    body: { role: 'provider', fullName: 'Chủ Phòng Khám', email: 'pk@clinic.vn', phone: '0918111333', password: 'Password123!', orgName: 'PK', orgType: 'clinic', orgArea: 'Q1', licenseNo: 'GP-PK', taxCode: '0313345700' }
  });
  assert.equal(okReg.status, 201, JSON.stringify(okReg.body));
});
