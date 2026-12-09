'use strict';
/**
 * S41-BE (F-6) — khai báo sức khỏe khi đặt lịch, màn thẩm định của cơ sở, ngày tái khám, khóa tiêm chủng do phòng khám,
 * chặn gán bác sĩ cho dịch vụ không phải y tế, cảnh báo điều phối lại khi bác sĩ báo vắng.
 * DB giả (fake-models). Các ràng buộc/SQL thật do smoke-health-screening.js kiểm trên SQL Server.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startTestApp } = require('./helpers/harness');
const {
  validateHealthDeclaration, checkNextVisitRange, validateMedicalRecord, NEXT_VISIT_MAX_DAYS
} = require('../src/utils/validators');
const {
  VET_CATEGORIES, isVetCategory, NEEDS_REASSIGN_SQL, REASSIGN_NOTE
} = require('../src/utils/vet-availability');

const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN, thứ Hai 2026-06-15
const TODAY = '2026-06-15';
const TOMORROW = '2026-06-16';
const DECL_MSG = 'Vui lòng xác nhận tình trạng sức khỏe của thú cưng trước khi đặt lịch này.';
const VET_NA_MSG = 'Dịch vụ này không cần bác sĩ thú y.';
const XSS = '<img src=x onerror=alert(1)>';

async function setup() {
  const app = await startTestApp({ now: NOW });
  const { call } = app;
  const { state } = app.testHelpers;
  const pwHash = bcrypt.hashSync('matkhau123', 4);
  let seq = 0;
  state.providers.push(
    { id: 'fac-a', name: 'Cơ sở A', area: 'Q1', isSample: false, isActive: true },
    { id: 'fac-b', name: 'Cơ sở B', area: 'Q2', isSample: false, isActive: true }
  );
  const mkSvc = (id, providerId, category) => ({
    id, providerId, category, categoryLabel: category, name: `DV ${id}`, priceVnd: 100000, unit: 'lượt',
    slotCapacity: 5, isSample: false, isActive: true, active: true
  });
  state.services.push(
    mkSvc('sv-med', 'fac-a', 'medical'), mkSvc('sv-groom', 'fac-a', 'grooming'),
    mkSvc('sv-hotel', 'fac-a', 'hotel'), mkSvc('sv-emg', 'fac-a', 'emergency')
  );
  async function staff(role, providerId, fullName) {
    seq += 1;
    const id = crypto.randomUUID();
    const email = `f6-${role}-${seq}@clinic.vn`;
    await app.testHelpers.addStaff(role, { id, email, phone: `09660000${String(seq).padStart(2, '0')}`, fullName, passwordHash: pwHash });
    const u = state.users.find((x) => x.id === id);
    u.providerId = providerId;
    u.status = 'active';
    const login = await call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } });
    return { token: login.data.token, user: login.data.user };
  }
  const prov = await staff('provider', 'fac-a', 'Chủ A');
  const provB = await staff('provider', 'fac-b', 'Chủ B');
  const vet1 = await staff('vet', 'fac-a', 'BS Một');
  const vet2 = await staff('vet', 'fac-a', 'BS Hai');
  const admin = await app.loginStaff('admin');
  const cust = await app.registerCustomer({ phone: '0909123456' });
  const other = await app.registerCustomer();
  const pet = await app.createPet(cust.token, { name: 'Milu' });
  const book = (token, petId, over = {}) => call('POST', '/bookings', {
    token, body: { petId, serviceId: 'sv-med', date: TOMORROW, time: '08:30', ...over }
  });
  const row = (id) => state.bookings.find((b) => b.id === id);
  const confirm = (id) => call('PATCH', `/bookings/${id}/confirm`, { token: prov.token });
  const assign = (id, vetId) => call('PATCH', `/bookings/${id}/vet`, { token: prov.token, body: { vetId } });
  return { app, call, state, prov, provB, vet1, vet2, admin, cust, other, pet, book, row, confirm, assign };
}

function assertAuditClean(state, forbidden = []) {
  assert.ok(state.auditLogs.length > 0);
  for (const l of state.auditLogs) {
    assert.ok(String(l.action).length <= 40, `action ≤ 40: ${l.action}`);
    assert.ok(String(l.targetType).length <= 20, `targetType ≤ 20: ${l.targetType}`);
    assert.ok(String(l.targetId).length <= 50, `targetId ≤ 50: ${l.targetId}`);
    assert.ok(l.detail === null || (typeof l.detail === 'string' && l.detail.length <= 500), 'detail là chuỗi ≤ 500 hoặc null');
  }
  const dump = JSON.stringify(state.auditLogs);
  for (const f of forbidden) assert.ok(!dump.includes(f), `audit không được chứa: ${f}`);
}

// ---------------------------------------------------------------------------------------------------------------
test('F-6 validator: khai báo sức khỏe theo nhóm dịch vụ', () => {
  assert.deepEqual(VET_CATEGORIES, ['medical', 'emergency']);
  assert.equal(isVetCategory('medical'), true);
  assert.equal(isVetCategory('grooming'), false);

  for (const cat of ['grooming', 'hotel']) {
    assert.equal(validateHealthDeclaration({}, cat).errors.healthDeclaration, DECL_MSG);
    assert.equal(validateHealthDeclaration({ healthDeclaration: false }, cat).errors.healthDeclaration, DECL_MSG);
    assert.equal(validateHealthDeclaration({ healthDeclaration: 'true' }, cat).errors.healthDeclaration, DECL_MSG);
    assert.equal(validateHealthDeclaration({ healthDeclaration: 1 }, cat).errors.healthDeclaration, DECL_MSG);
    assert.deepEqual(validateHealthDeclaration({ healthDeclaration: true }, cat).value, { healthDeclaration: true, healthNotes: null });
    assert.equal(validateHealthDeclaration({ healthDeclaration: true, healthNotes: '   ' }, cat).value.healthNotes, null);
    assert.equal(validateHealthDeclaration({ healthDeclaration: true, healthNotes: '  ho nhẹ  ' }, cat).value.healthNotes, 'ho nhẹ');
    assert.equal(validateHealthDeclaration({ healthDeclaration: true, healthNotes: 'x'.repeat(500) }, cat).value.healthNotes.length, 500);
    assert.ok(validateHealthDeclaration({ healthDeclaration: true, healthNotes: 'x'.repeat(501) }, cat).errors.healthNotes);
    assert.ok(validateHealthDeclaration({ healthDeclaration: true, healthNotes: 123 }, cat).errors.healthNotes);
    assert.equal(validateHealthDeclaration({ healthDeclaration: true, healthNotes: XSS }, cat).value.healthNotes, XSS, 'không lọc HTML ở backend');
    // ghi chú quá dài + thiếu khai báo: báo cả hai lỗi
    const both = validateHealthDeclaration({ healthNotes: 'x'.repeat(501) }, cat).errors;
    assert.ok(both.healthDeclaration && both.healthNotes);
  }
  for (const cat of ['medical', 'emergency', undefined]) {
    const r = validateHealthDeclaration({ healthDeclaration: true, healthNotes: 'bỏ qua' }, cat);
    assert.deepEqual(r.errors, {});
    assert.deepEqual(r.value, { healthDeclaration: false, healthNotes: null });
    assert.deepEqual(validateHealthDeclaration({ healthNotes: 123, healthDeclaration: 'x' }, cat).errors, {});
  }
});

test('F-6 validator: ngày tái khám', () => {
  assert.equal(NEXT_VISIT_MAX_DAYS, 366);
  assert.equal(checkNextVisitRange(null, '2026-06-14'), null);
  assert.equal(checkNextVisitRange('2026-06-14', '2026-06-14'), null, 'bằng ngày khám được phép');
  assert.ok(checkNextVisitRange('2026-06-13', '2026-06-14'), 'trước ngày khám bị từ chối');
  assert.equal(checkNextVisitRange('2027-06-15', '2026-06-14'), null, 'ngày khám + 366 ngày được phép');
  assert.ok(checkNextVisitRange('2027-06-16', '2026-06-14'), '> 366 ngày bị từ chối');
  const base = { subjective: 's', objective: 'o', assessment: 'a', plan: 'p', visitDate: TODAY };
  assert.equal(validateMedicalRecord(base, TODAY).value.nextVisitDate, null);
  assert.equal(validateMedicalRecord({ ...base, nextVisitDate: '' }, TODAY).value.nextVisitDate, null);
  assert.equal(validateMedicalRecord({ ...base, nextVisitDate: '2026-07-01' }, TODAY).value.nextVisitDate, '2026-07-01');
  assert.ok(validateMedicalRecord({ ...base, nextVisitDate: '2026-13-40' }, TODAY).errors.nextVisitDate);
  assert.ok(validateMedicalRecord({ ...base, nextVisitDate: 20260701 }, TODAY).errors.nextVisitDate);
});

test('F-6: needsReassign dùng MỘT truy vấn gộp (EXISTS), không N+1', async () => {
  const sql = NEEDS_REASSIGN_SQL('b');
  assert.match(sql, /EXISTS/);
  assert.match(sql, /Vet_Absences/);
  assert.match(sql, /Vet_AbsenceSlots/);
  assert.match(sql, /COALESCE\(b\.VetId, b\.PreferredVetId\)/);
  assert.equal(REASSIGN_NOTE, 'Bác sĩ đã báo vắng vào thời gian này');

  const calls = [];
  const rows = Array.from({ length: 50 }, (_, i) => ({
    BookingId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, BookingCode: `BK-${i}`, ProviderId: 'fac-a',
    BookingDate: '2026-06-16', BookingTime: '08:30', Status: 'pending', NeedsReassign: i % 2
  }));
  const stubDb = {
    async query(text, params) {
      calls.push({ text, params });
      if (/COUNT\(\*\) AS total/.test(text)) return [{ total: 50 }];
      if (/GROUP BY b\.Status/.test(text)) return [];
      if (/COUNT\(\*\) AS n/.test(text)) return [{ n: 25 }];
      return rows;
    }
  };
  const model = require('../src/models/booking.model')(stubDb);
  const res = await model.listByProvider('fac-a', { needsReassign: true, today: TODAY }, { offset: 0, limit: 50 });
  assert.equal(calls.length, 4, 'đếm + danh sách + summary theo trạng thái + summary needsReassign — không phụ thuộc số dòng');
  assert.equal(res.items.length, 50);
  assert.equal(res.summary.needsReassign, 25);
  assert.equal(res.items[1].needsReassign, true);
  assert.equal(res.items[1].reassignNote, REASSIGN_NOTE);
  assert.equal(res.items[0].reassignNote, null);
  for (const c of calls) assert.ok(c.params.today, 'mọi truy vấn đều nhận @today');
  assert.match(calls[0].text, /Vet_Absences/, 'bộ lọc nằm trong câu COUNT phân trang');
  assert.match(calls[1].text, /Vet_Absences/, 'bộ lọc nằm trong câu danh sách');
});

// ---------------------------------------------------------------------------------------------------------------
test('F-6 đặt lịch: khai báo sức khỏe theo nhóm dịch vụ, DTO và quyền xem healthNotes', async (t) => {
  const { app, call, state, prov, provB, vet1, cust, other, pet, book, row, confirm, assign } = await setup();
  t.after(app.close);
  let slot = 0;
  const times = ['08:30', '09:30', '10:30', '14:00', '15:30', '16:30', '18:00', '19:30'];
  // Mỗi vòng 8 khung giờ chuyển sang ngày kế tiếp để cùng một thú cưng không bị trùng giờ.
  const nextSlot = () => { const i = slot++; return { time: times[i % times.length], date: new Date(Date.UTC(2026, 5, 20 + Math.floor(i / times.length))).toISOString().slice(0, 10) }; };

  for (const [svc, label] of [['sv-groom', 'grooming'], ['sv-hotel', 'hotel']]) {
    await t.test(`${label}: thiếu / false / sai kiểu -> 422 errors.healthDeclaration`, async () => {
      for (const body of [{}, { healthDeclaration: false }, { healthDeclaration: 'true' }, { healthDeclaration: null }]) {
        const r = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), ...body });
        assert.equal(r.status, 422, JSON.stringify(body));
        assert.equal(r.body.errors.healthDeclaration, DECL_MSG);
      }
      const long = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), healthDeclaration: true, healthNotes: 'x'.repeat(501) });
      assert.equal(long.status, 422);
      assert.ok(long.body.errors.healthNotes);
      const bad = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), healthDeclaration: true, healthNotes: { a: 1 } });
      assert.equal(bad.status, 422);
    });

    await t.test(`${label}: có khai báo + ghi chú -> 201, lưu giờ server, DTO khách đúng`, async () => {
      const r = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), healthDeclaration: true, healthNotes: `  ${XSS}  ` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.data.healthDeclaration, true);
      assert.equal(r.data.healthNotes, XSS, 'cắt khoảng trắng nhưng giữ nguyên nội dung');
      assert.equal(r.data.healthDeclaredAt, undefined, 'DTO khách không lộ healthDeclaredAt');
      assert.equal(row(r.data.id).healthDeclaredAt, '2026-06-15T03:00:00.000Z');
      const none = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), healthDeclaration: true });
      assert.equal(none.status, 201);
      assert.equal(none.data.healthNotes, null);
      assert.equal(row(none.data.id).healthNotes, null);
    });
  }

  await t.test('medical / emergency: bỏ qua cả hai trường, không báo lỗi, lưu 0/NULL', async () => {
    for (const svc of ['sv-med', 'sv-emg']) {
      const r = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), healthDeclaration: true, healthNotes: 'ghi chú' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.data.healthDeclaration, false);
      assert.equal(r.data.healthNotes, null);
      const stored = row(r.data.id);
      assert.equal(Boolean(stored.healthDeclaration), false);
      assert.equal(stored.healthNotes, null);
      assert.equal(stored.healthDeclaredAt, null);
      const junk = await book(cust.token, pet.id, { serviceId: svc, ...nextSlot(), healthDeclaration: 'x', healthNotes: 999 });
      assert.equal(junk.status, 201);
    }
  });

  await t.test('DTO khách thấy lại ghi chú của chính mình; khách khác không thấy lịch', async () => {
    const mine = (await call('GET', '/bookings?limit=50', { token: cust.token })).data.items;
    const withNotes = mine.find((b) => b.healthNotes === XSS);
    assert.ok(withNotes);
    assert.equal(withNotes.healthDeclaration, true);
    const theirs = (await call('GET', '/bookings?limit=50', { token: other.token })).data.items;
    assert.equal(theirs.length, 0);
    assert.ok(mine.every((b) => typeof b.healthDeclaration === 'boolean'));
  });

  await t.test('DTO cơ sở chủ lịch có healthDeclaration + healthNotes (nguyên văn); cơ sở khác không thấy lịch', async () => {
    const mine = (await call('GET', '/provider/bookings?limit=50', { token: prov.token })).data.items;
    const g = mine.find((b) => b.healthNotes === XSS);
    assert.ok(g, 'cơ sở sở hữu thấy ghi chú nguyên văn (giao diện chịu trách nhiệm escape)');
    assert.equal(g.healthDeclaration, true);
    assert.ok(mine.every((b) => typeof b.healthDeclaration === 'boolean'));
    const b = (await call('GET', '/provider/bookings?limit=50', { token: provB.token })).data;
    assert.equal(b.items.length, 0);
    assert.ok(!JSON.stringify(b).includes(XSS));
  });

  await t.test('bác sĩ và API công khai KHÔNG thấy healthNotes/healthDeclaration', async () => {
    const m = (await book(cust.token, pet.id, { serviceId: 'sv-med', date: '2026-06-17', time: '08:30', notes: 'khám' })).data;
    assert.equal((await confirm(m.id)).status, 200);
    assert.equal((await assign(m.id, vet1.user.id)).status, 200);
    const list = await call('GET', '/vet/bookings', { token: vet1.token });
    assert.equal(list.status, 200);
    assert.ok(list.data.items.length >= 1);
    const detail = await call('GET', `/vet/bookings/${m.id}`, { token: vet1.token });
    assert.equal(detail.status, 200);
    for (const dump of [JSON.stringify(list.body), JSON.stringify(detail.body)]) {
      assert.ok(!/health/i.test(dump), 'DTO bác sĩ không chứa trường sức khỏe của lịch');
      assert.ok(!dump.includes(XSS));
    }
    for (const path of ['/services', '/services/sv-groom', '/providers', '/services/sv-groom/slots?date=2026-06-20']) {
      const r = await call('GET', path);
      assert.equal(r.status, 200);
      assert.ok(!/healthNotes|healthDeclaration/.test(JSON.stringify(r.body)), path);
    }
  });

  await t.test('chuyển chi nhánh (B3c) không đụng tới cột khai báo sức khỏe (hợp đồng nguồn model)', () => {
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/models/booking.model.js'), 'utf8');
    const start = src.indexOf('async transferBranch');
    assert.ok(start > 0);
    const body = src.slice(start, src.indexOf('\n    async ', start + 10));
    assert.match(body, /UPDATE dbo\.Bookings/);
    assert.ok(!/Health/.test(body), 'UPDATE chuyển chi nhánh không được ghi/xóa HealthDeclaration/HealthNotes/HealthDeclaredAt');
  });

  await t.test('CK_Bookings_HealthNotes mô phỏng: ghi chú khi chưa cam kết bị từ chối ở tầng model', async () => {
    await assert.rejects(
      () => app.models.bookings.create({
        id: crypto.randomUUID(), code: 'BK-CKTEST01', ownerId: cust.user.id, petId: pet.id, petName: 'Milu', serviceId: 'sv-groom',
        providerId: 'fac-a', serviceName: 'x', providerName: 'x', priceVnd: 1, date: '2026-06-25', time: '08:30', notes: '',
        healthDeclaration: false, healthNotes: 'không hợp lệ', status: 'pending'
      }, { capacity: 5 }),
      /CK_Bookings_HealthNotes/
    );
  });

  assertAuditClean(state, [XSS, 'dị ứng nhẹ', 'ghi chú']);
});

// ---------------------------------------------------------------------------------------------------------------
test('F-6 health-screening: quyền, trạng thái, nhóm dịch vụ, giới hạn 10 mũi, không rò thông tin', async (t) => {
  const { app, call, state, prov, provB, vet1, admin, cust, other, pet, book, row, confirm } = await setup();
  t.after(app.close);
  const g = (await book(cust.token, pet.id, { serviceId: 'sv-groom', time: '08:30', healthDeclaration: true, healthNotes: 'hơi mệt' })).data;
  const screen = (id, token = prov.token) => call('GET', `/provider/bookings/${id}/health-screening`, { token });

  await t.test('cơ sở sở hữu: đúng trường, thú cưng chưa có mũi tiêm', async () => {
    const r = await screen(g.id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(r.data).sort(), ['bookingId', 'hasOverdueVaccine', 'healthDeclaration', 'healthDeclaredAt', 'healthNotes', 'pet', 'vaccinations']);
    assert.deepEqual(Object.keys(r.data.pet).sort(), ['id', 'name', 'species']);
    assert.equal(r.data.bookingId, g.id);
    assert.equal(r.data.healthDeclaration, true);
    assert.equal(r.data.healthNotes, 'hơi mệt');
    assert.equal(r.data.healthDeclaredAt, '2026-06-15T03:00:00.000Z');
    assert.equal(r.data.pet.name, 'Milu');
    assert.equal(r.data.pet.species, 'dog');
    assert.deepEqual(r.data.vaccinations, []);
    assert.equal(r.data.hasOverdueVaccine, false);
    const dump = JSON.stringify(r.body);
    assert.ok(!dump.includes('0909123456'), 'không lộ SĐT chủ');
    assert.ok(!dump.includes(cust.user.email), 'không lộ email chủ');
    assert.ok(!/weight|medicalRecord|subjective/i.test(dump), 'không cân nặng / bệnh án');
  });

  await t.test('tối đa 10 mũi gần nhất; hasOverdueVaccine tính trên toàn bộ (tái dùng luật cũ)', async () => {
    for (let i = 1; i <= 12; i += 1) {
      const d = String(i).padStart(2, '0');
      const r = await call('POST', `/pets/${pet.id}/vaccinations`, { token: cust.token, body: { vaccineName: `Vac ${d}`, administeredOn: `2026-05-${d}`, nextDueOn: `2027-05-${d}` } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    let r = await screen(g.id);
    assert.equal(r.data.vaccinations.length, 10);
    assert.deepEqual(r.data.vaccinations.map((v) => v.vaccineName), ['Vac 12', 'Vac 11', 'Vac 10', 'Vac 09', 'Vac 08', 'Vac 07', 'Vac 06', 'Vac 05', 'Vac 04', 'Vac 03']);
    assert.deepEqual(Object.keys(r.data.vaccinations[0]).sort(), ['administeredOn', 'nextDueOn', 'source', 'status', 'vaccineName']);
    assert.equal(r.data.vaccinations[0].source, 'owner');
    assert.equal(r.data.vaccinations[0].status, 'ok');
    assert.equal(r.data.hasOverdueVaccine, false);
    // mũi cũ quá hạn nằm ngoài 10 mũi gần nhất nhưng vẫn làm hasOverdueVaccine = true
    const od = await call('POST', `/pets/${pet.id}/vaccinations`, { token: cust.token, body: { vaccineName: 'Dại', administeredOn: '2025-06-01', nextDueOn: '2026-06-01' } });
    assert.equal(od.status, 201);
    r = await screen(g.id);
    assert.equal(r.data.vaccinations.length, 10);
    assert.ok(!r.data.vaccinations.some((v) => v.vaccineName === 'Dại'));
    assert.equal(r.data.hasOverdueVaccine, true);
  });

  await t.test('quyền: cơ sở khác 404; khách / bác sĩ / admin 403; id sai không 200', async () => {
    assert.equal((await screen(g.id, provB.token)).status, 404);
    for (const tk of [cust.token, vet1.token, admin.token]) assert.equal((await screen(g.id, tk)).status, 403);
    assert.equal((await call('GET', `/provider/bookings/${g.id}/health-screening`)).status, 401);
    assert.ok((await screen('not-a-uuid')).status >= 400);
    assert.equal((await screen('11111111-1111-4111-8111-111111111111')).status, 404);
  });

  await t.test('không ghi audit khi xem', async () => {
    const before = state.auditLogs.length;
    assert.equal((await screen(g.id)).status, 200);
    assert.equal(state.auditLogs.length, before);
  });

  await t.test('nhóm medical -> 409 not_applicable; lịch đã hủy / hoàn tất -> 409 not_applicable', async () => {
    const m = (await book(cust.token, pet.id, { serviceId: 'sv-med', time: '09:30' })).data;
    const r = await screen(m.id);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'not_applicable');
    const h = (await book(cust.token, pet.id, { serviceId: 'sv-hotel', time: '10:30', healthDeclaration: true })).data;
    assert.equal((await screen(h.id)).status, 200, 'hotel pending áp dụng');
    assert.equal((await confirm(h.id)).status, 200);
    assert.equal((await screen(h.id)).status, 200, 'hotel confirmed áp dụng');
    row(h.id).status = 'completed';
    assert.equal((await screen(h.id)).body.code, 'not_applicable');
    const c = (await book(cust.token, pet.id, { serviceId: 'sv-groom', time: '14:00', healthDeclaration: true })).data;
    assert.equal((await call('PATCH', `/bookings/${c.id}/cancel`, { token: cust.token, body: {} })).status, 200);
    const rc = await screen(c.id);
    assert.equal(rc.status, 409);
    assert.equal(rc.body.code, 'not_applicable');
  });

  await t.test('thú cưng đã xóa: pet = null, danh sách mũi rỗng', async () => {
    const p2 = await app.createPet(cust.token, { name: 'Tạm' });
    const b = (await book(cust.token, p2.id, { serviceId: 'sv-groom', time: '15:30', healthDeclaration: true })).data;
    assert.equal((await call('DELETE', `/pets/${p2.id}`, { token: cust.token })).status, 200);
    const r = await screen(b.id);
    assert.equal(r.status, 200);
    assert.equal(r.data.pet, null);
    assert.deepEqual(r.data.vaccinations, []);
    assert.equal(r.data.hasOverdueVaccine, false);
    void other;
  });
});

// ---------------------------------------------------------------------------------------------------------------
async function closedVisit(ctx, { time, date = '2026-06-14', petId, body = {} }) {
  const { call, vet1, book, cust, confirm, assign, row, pet } = ctx;
  const b = (await book(cust.token, petId || pet.id, { serviceId: 'sv-med', time })).data;
  assert.equal((await confirm(b.id)).status, 200);
  assert.equal((await assign(b.id, vet1.user.id)).status, 200);
  row(b.id).date = date; // đưa về quá khứ để bác sĩ được ghi bệnh án
  const mr = (nextVisitDate) => call('POST', `/vet/bookings/${b.id}/medical-record`, {
    token: vet1.token, body: { subjective: 's', objective: 'o', assessment: 'a', plan: 'p', ...body, ...(nextVisitDate === undefined ? {} : { nextVisitDate }) }
  });
  return { b, mr };
}

test('F-6 ngày tái khám: kiểm hợp lệ, lưu, hiển thị ở bệnh án và dashboard khách', async (t) => {
  const ctx = await setup();
  const { app, call, vet1, cust, other, pet, state } = ctx;
  t.after(app.close);

  await t.test('sai định dạng / trước ngày khám / > 366 ngày -> 422 errors.nextVisitDate, không tạo bệnh án', async () => {
    const { b, mr } = await closedVisit(ctx, { time: '08:30' });
    for (const bad of ['2026-13-40', 'abc', 20260701, '2026-06-13', '2027-06-16']) {
      const r = await mr(bad);
      assert.equal(r.status, 422, String(bad));
      assert.ok(r.body.errors.nextVisitDate, String(bad));
    }
    assert.equal(state.records.filter((x) => x.bookingId === b.id).length, 0);
    // biên: ngày khám + 366 ngày hợp lệ
    const ok = await mr('2027-06-15');
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.data.nextVisitDate, '2027-06-15');
  });

  await t.test('bằng ngày khám hợp lệ; bỏ trống -> null; hiển thị cho khách và bác sĩ', async () => {
    const same = await closedVisit(ctx, { time: '09:30' });
    const r1 = await same.mr('2026-06-14');
    assert.equal(r1.status, 201);
    assert.equal(r1.data.nextVisitDate, '2026-06-14');
    const none = await closedVisit(ctx, { time: '10:30' });
    const r2 = await none.mr();
    assert.equal(r2.status, 201);
    assert.equal(r2.data.nextVisitDate, null);
    const withDate = await closedVisit(ctx, { time: '14:00' });
    assert.equal((await withDate.mr('2026-07-20')).status, 201);

    const recs = (await call('GET', `/pets/${pet.id}/medical-records`, { token: cust.token })).data.items;
    assert.ok(recs.every((r) => 'nextVisitDate' in r));
    assert.ok(recs.some((r) => r.nextVisitDate === '2026-07-20'));
    const agg = (await call('GET', `/health-records?petId=${pet.id}`, { token: cust.token })).data;
    assert.ok(agg.medicalRecords.some((r) => r.nextVisitDate === '2026-07-20'));
    const detail = (await call('GET', `/vet/bookings/${withDate.b.id}`, { token: vet1.token })).data;
    assert.equal(detail.bookingMedicalRecord.nextVisitDate, '2026-07-20');
  });

  await t.test('CK_MedicalRecords_NextVisit mô phỏng ở tầng model', async () => {
    await assert.rejects(
      () => app.models.health.addMedicalRecord({
        id: crypto.randomUUID(), petId: pet.id, vetId: vet1.user.id, bookingId: null, visitDate: '2026-06-14',
        subjective: 's', objective: 'o', assessment: 'a', plan: 'p', nextVisitDate: '2026-06-13'
      }),
      /CK_MedicalRecords_NextVisit/
    );
  });

  await t.test('dashboard khách: nextVisits tối đa 5, tăng dần, chỉ date >= hôm nay, chỉ của chính chủ', async () => {
    const pet2 = await app.createPet(cust.token, { name: 'Mít' });
    const dates = [
      ['15:30', '2026-06-14', pet.id], // đã qua => loại
      ['16:30', '2026-06-15', pet2.id], // hôm nay => lấy
      ['18:00', '2026-12-01', pet.id],
      ['19:30', '2026-08-01', pet2.id],
      ['08:30', '2026-09-09', pet.id],
      ['09:30', '2026-07-30', pet2.id],
      ['10:30', '2026-10-10', pet.id]
    ];
    const made = {};
    for (const [time, nextDate, petId] of dates) {
      // ngày khám 2026-06-13 để có thể đặt ngày tái khám 2026-06-14 (đã qua)
      const v = await closedVisit(ctx, { time: time === '15:30' ? '15:30' : time, date: '2026-06-13', petId, body: {} });
      const r = await v.mr(nextDate);
      assert.equal(r.status, 201, `${nextDate}: ${JSON.stringify(r.body)}`);
      made[nextDate] = r.data.id;
    }
    const d = (await call('GET', '/dashboard/customer', { token: cust.token })).data;
    assert.ok(Array.isArray(d.nextVisits));
    assert.equal(d.nextVisits.length, 5);
    const got = d.nextVisits.map((x) => x.date);
    assert.deepEqual(got, [...got].sort());
    assert.ok(got.every((x) => x >= TODAY));
    assert.ok(!got.includes('2026-06-14'), 'ngày đã qua bị loại');
    assert.equal(got[0], '2026-06-15', 'hôm nay được tính');
    assert.deepEqual(Object.keys(d.nextVisits[0]).sort(), ['date', 'petId', 'petName', 'recordId']);
    assert.equal(d.nextVisits[0].petName, 'Mít');
    assert.equal(d.nextVisits[0].recordId, made['2026-06-15']);
    assert.ok(!got.includes('2026-12-01'), 'giới hạn 5: ngày xa nhất bị cắt');
    // các trường cũ không đổi
    assert.deepEqual(Object.keys(d).sort(), ['bookings', 'nextVisits', 'petCount', 'vaccines']);
    const o = (await call('GET', '/dashboard/customer', { token: other.token })).data;
    assert.deepEqual(o.nextVisits, []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test('F-6 tiêm chủng do phòng khám: khóa với khách (hồi quy), bản owner xóa được', async (t) => {
  const ctx = await setup();
  const { app, call, vet1, cust, other, pet, book, confirm, assign, row } = ctx;
  t.after(app.close);
  const b = (await book(cust.token, pet.id, { time: '08:30' })).data;
  await confirm(b.id);
  await assign(b.id, vet1.user.id);
  row(b.id).date = '2026-06-14';
  const clinic = await call('POST', `/vet/bookings/${b.id}/vaccinations`, { token: vet1.token, body: { vaccineName: 'Dại', administeredOn: '2026-06-14', nextDueOn: '2027-06-14' } });
  assert.equal(clinic.status, 201);
  assert.equal(clinic.data.source, 'clinic');
  const owner = await call('POST', `/pets/${pet.id}/vaccinations`, { token: cust.token, body: { vaccineName: 'Care', administeredOn: '2026-05-01' } });
  assert.equal(owner.status, 201);
  assert.equal(owner.data.source, 'owner');

  await t.test('(a) không xóa được bản clinic (409)', async () => {
    const r = await call('DELETE', `/pets/${pet.id}/vaccinations/${clinic.data.id}`, { token: cust.token });
    assert.equal(r.status, 409);
    assert.ok(await app.models.health.getVaccination(pet.id, clinic.data.id));
    const still = (await call('GET', `/health-records?petId=${pet.id}`, { token: cust.token })).data.vaccinations;
    assert.ok(still.some((v) => v.id === clinic.data.id));
  });
  await t.test('(b) không có đường sửa cho khách (PUT/PATCH không tồn tại)', async () => {
    for (const method of ['PUT', 'PATCH']) {
      const r = await call(method, `/pets/${pet.id}/vaccinations/${clinic.data.id}`, { token: cust.token, body: { vaccineName: 'Đổi tên' } });
      assert.equal(r.status, 404, method);
    }
    const still = (await call('GET', `/health-records?petId=${pet.id}`, { token: cust.token })).data.vaccinations;
    assert.equal(still.find((v) => v.id === clinic.data.id).vaccineName, 'Dại');
  });
  await t.test('(d) bản của thú cưng người khác -> 404 (clinic và owner đều không xóa được)', async () => {
    assert.equal((await call('DELETE', `/pets/${pet.id}/vaccinations/${clinic.data.id}`, { token: other.token })).status, 404);
    assert.equal((await call('DELETE', `/pets/${pet.id}/vaccinations/${owner.data.id}`, { token: other.token })).status, 404);
  });
  await t.test('(c) khách vẫn xóa được bản owner của chính mình', async () => {
    const r = await call('DELETE', `/pets/${pet.id}/vaccinations/${owner.data.id}`, { token: cust.token });
    assert.equal(r.status, 200);
    const left = (await call('GET', `/health-records?petId=${pet.id}`, { token: cust.token })).data.vaccinations;
    assert.deepEqual(left.map((v) => v.id), [clinic.data.id]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
test('F-6 vet_not_applicable: chặn gán/chọn bác sĩ cho dịch vụ không phải y tế', async (t) => {
  const ctx = await setup();
  const { app, call, state, prov, vet1, cust, pet, book, row, confirm, assign } = ctx;
  t.after(app.close);
  state.vetFacilities.push({ vetId: vet1.user.id, providerId: 'fac-a', status: 'active', scheduleCustom: false });
  const bad = (r, field) => {
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.equal(r.body.code, 'vet_not_applicable');
    assert.equal(r.body.message, VET_NA_MSG);
    assert.equal(r.body.errors[field], VET_NA_MSG);
  };

  await t.test('(a) assignVet: grooming/hotel -> 422; medical/emergency bình thường; vetId:null luôn được', async () => {
    const g = (await book(cust.token, pet.id, { serviceId: 'sv-groom', time: '08:30', healthDeclaration: true })).data;
    bad(await assign(g.id, vet1.user.id), 'vetId');
    const h = (await book(cust.token, pet.id, { serviceId: 'sv-hotel', time: '09:30', healthDeclaration: true })).data;
    bad(await assign(h.id, vet1.user.id), 'vetId');
    assert.equal(row(g.id).vetId ?? null, null, 'không ghi gì khi bị chặn');
    const m = (await book(cust.token, pet.id, { serviceId: 'sv-med', time: '10:30' })).data;
    assert.equal((await assign(m.id, vet1.user.id)).status, 200);
    const e = (await book(cust.token, pet.id, { serviceId: 'sv-emg', time: '14:00' })).data;
    assert.equal((await assign(e.id, vet1.user.id)).status, 200);
    // dữ liệu cũ: lịch grooming đã có VetId -> gỡ bác sĩ vẫn được, không sửa dữ liệu khi chỉ đọc
    row(g.id).vetId = vet1.user.id;
    const list = (await call('GET', '/provider/bookings?limit=50', { token: prov.token })).data.items;
    assert.equal(list.find((x) => x.id === g.id).vet.id, vet1.user.id, 'dữ liệu cũ giữ nguyên');
    const rm = await assign(g.id, null);
    assert.equal(rm.status, 200);
    assert.equal(rm.data.vet, null);
    // trạng thái / định dạng vẫn kiểm trước: id lạ không phải uuid -> 422 validation
    assert.equal((await assign(g.id, 'abc')).status, 422);
  });

  await t.test('(b) POST /bookings với preferredVetId: grooming/hotel -> 422; medical/emergency 201', async () => {
    bad(await book(cust.token, pet.id, { serviceId: 'sv-groom', time: '15:30', healthDeclaration: true, preferredVetId: vet1.user.id }), 'preferredVetId');
    bad(await book(cust.token, pet.id, { serviceId: 'sv-hotel', time: '15:30', healthDeclaration: true, preferredVetId: vet1.user.id }), 'preferredVetId');
    assert.equal((await book(cust.token, pet.id, { serviceId: 'sv-med', time: '15:30', preferredVetId: vet1.user.id })).status, 201);
    assert.equal((await book(cust.token, pet.id, { serviceId: 'sv-emg', time: '16:30', preferredVetId: vet1.user.id })).status, 201);
    // chỉ có preferredVetId sai định dạng vẫn là lỗi định dạng thường
    assert.equal((await book(cust.token, pet.id, { serviceId: 'sv-groom', time: '18:00', healthDeclaration: true, preferredVetId: 'x' })).status, 422);
  });

  await t.test('(c) GET /services/:id/vets: grooming/hotel -> [] không lỗi; medical có bác sĩ', async () => {
    for (const svc of ['sv-groom', 'sv-hotel']) {
      const r = await call('GET', `/services/${svc}/vets?date=2026-06-20`);
      assert.equal(r.status, 200);
      assert.deepEqual(r.data.vets, []);
    }
    for (const svc of ['sv-med', 'sv-emg']) {
      const r = await call('GET', `/services/${svc}/vets?date=2026-06-20`);
      assert.equal(r.status, 200);
      assert.equal(r.data.vets.length, 1);
    }
    assert.equal((await call('GET', '/services/sv-groom/vets?date=2020-01-01')).status, 422, 'ngày quá khứ vẫn kiểm trước');
  });

  await t.test('(d) xác nhận lịch KHÔNG tự gán PreferredVetId cho grooming (dữ liệu cũ); medical vẫn tự gán', async () => {
    const g = (await book(cust.token, pet.id, { serviceId: 'sv-groom', time: '19:30', date: '2026-06-17', healthDeclaration: true })).data;
    row(g.id).preferredVetId = vet1.user.id; // dữ liệu cũ
    const rg = await confirm(g.id);
    assert.equal(rg.status, 200);
    assert.equal(rg.data.vet, null);
    assert.equal(row(g.id).vetId ?? null, null);
    const m = (await book(cust.token, pet.id, { serviceId: 'sv-med', time: '19:30', date: '2026-06-18', preferredVetId: vet1.user.id })).data;
    const rm = await confirm(m.id);
    assert.equal(rm.status, 200);
    assert.equal(rm.data.vet.id, vet1.user.id);
  });

  assertAuditClean(state);
});

// ---------------------------------------------------------------------------------------------------------------
test('F-6 needsReassign: tính động theo lịch vắng, summary toàn bộ, bộ lọc, affectedBookings, không lộ lý do', async (t) => {
  const ctx = await setup();
  const { app, call, state, prov, provB, vet1, vet2, cust, pet, book, row, confirm, assign } = ctx;
  t.after(app.close);
  const REASON = 'Việc riêng gia đình XYZ';
  const list = async (qs = '', token = prov.token) => call('GET', `/provider/bookings${qs}`, { token });
  const flagged = async (qs = '') => (await list(qs)).data.items.filter((x) => x.needsReassign).map((x) => x.id).sort();

  const b1 = (await book(cust.token, pet.id, { time: '08:30' })).data; // confirmed + vet1
  await confirm(b1.id); await assign(b1.id, vet1.user.id);
  const b2 = (await book(cust.token, pet.id, { time: '09:30', preferredVetId: vet1.user.id })).data; // pending, giữ chỗ bằng PreferredVetId
  const b3 = (await book(cust.token, pet.id, { time: '10:30' })).data; // pending, không bác sĩ
  const b4 = (await book(cust.token, pet.id, { time: '08:30', date: '2026-06-17' })).data; // vet2, ngày khác
  await confirm(b4.id); await assign(b4.id, vet2.user.id);
  const b5 = (await book(cust.token, pet.id, { time: '15:30' })).data; // confirmed + vet1
  await confirm(b5.id); await assign(b5.id, vet1.user.id);
  const overview = async () => (await call('GET', '/provider/overview', { token: prov.token })).data;
  const expectIds = (...bs) => bs.map((b) => b.id).sort();

  await t.test('chưa có lịch vắng: không cờ nào, summary/overview = 0', async () => {
    const r = await list();
    assert.equal(r.status, 200);
    assert.ok(r.data.items.every((x) => x.needsReassign === false && x.reassignNote === null));
    assert.equal(r.data.summary.needsReassign, 0);
    assert.equal((await overview()).needsReassignCount, 0);
  });

  let absId;
  await t.test('bác sĩ báo vắng cả ngày: affectedBookings, cờ, thông điệp cố định, summary, overview', async () => {
    const r = await call('POST', '/vet/absences', { token: vet1.token, body: { from: TOMORROW, to: TOMORROW, mode: 'closed', reason: REASON } });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
    assert.equal(r.data.affectedBookings, 3, 'b1, b2, b5 (pending|confirmed của bác sĩ trong khoảng vắng)');
    absId = r.data.id;
    assert.deepEqual(await flagged(), expectIds(b1, b2, b5));
    const all = (await list()).data;
    const item = all.items.find((x) => x.id === b1.id);
    assert.equal(item.reassignNote, REASSIGN_NOTE);
    assert.equal(all.items.find((x) => x.id === b3.id).needsReassign, false);
    assert.equal(all.items.find((x) => x.id === b4.id).needsReassign, false, 'bác sĩ khác / ngày khác');
    assert.equal(all.summary.needsReassign, 3);
    assert.equal((await overview()).needsReassignCount, 3);
    const dump = JSON.stringify([all, await overview()]);
    assert.ok(!dump.includes(REASON), 'KHÔNG trả lý do tự gõ của bác sĩ');
    assert.ok(!dump.includes('"reason"'));
  });

  await t.test('bộ lọc needsReassign=1: chỉ các dòng đó; giá trị sai -> 422; summary không theo trang', async () => {
    const f = await list('?needsReassign=1');
    assert.equal(f.status, 200);
    assert.deepEqual(f.data.items.map((x) => x.id).sort(), expectIds(b1, b2, b5));
    assert.equal(f.body.meta.total, 3);
    const paged = await list('?needsReassign=1&limit=1');
    assert.equal(paged.data.items.length, 1);
    assert.equal(paged.body.meta.total, 3);
    assert.equal(paged.data.summary.needsReassign, 3, 'đếm tổng ≠ chỉ trang hiện tại');
    const page1 = await list('?limit=1');
    assert.equal(page1.data.items.length, 1);
    assert.equal(page1.data.summary.needsReassign, 3);
    const withStatus = await list('?needsReassign=1&status=pending');
    assert.deepEqual(withStatus.data.items.map((x) => x.id), [b2.id]);
    assert.equal(withStatus.data.summary.needsReassign, 3, 'summary bỏ qua bộ lọc trạng thái');
    for (const v of ['0', 'x', 'true', '2']) {
      const r = await list(`?needsReassign=${v}`);
      assert.equal(r.status, 422, v);
      assert.ok(r.body.errors.needsReassign);
    }
    assert.equal((await list('?needsReassign=')).status, 200, 'rỗng = bỏ lọc');
  });

  await t.test('cơ sở khác không bị ảnh hưởng', async () => {
    const r = await list('', provB.token);
    assert.equal(r.data.summary.needsReassign, 0);
    assert.equal((await list('?needsReassign=1', provB.token)).data.items.length, 0);
  });

  await t.test('vắng "custom": khác giờ không bật cờ; trùng giờ bật cờ (dùng luật B2)', async () => {
    const put = (slots) => call('PUT', `/vet/absences/${absId}`, { token: vet1.token, body: { from: TOMORROW, to: TOMORROW, mode: 'custom', slots } });
    let r = await put(['14:00']);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.data.affectedBookings, 0);
    assert.deepEqual(await flagged(), []);
    assert.equal((await list()).data.summary.needsReassign, 0);
    r = await put(['08:30']);
    assert.equal(r.data.affectedBookings, 1);
    assert.deepEqual(await flagged(), expectIds(b1));
    r = await call('PUT', `/vet/absences/${absId}`, { token: vet1.token, body: { from: TOMORROW, to: TOMORROW, mode: 'closed' } });
    assert.equal(r.data.affectedBookings, 3);
    assert.deepEqual(await flagged(), expectIds(b1, b2, b5));
  });

  await t.test('bác sĩ xóa lịch vắng -> cờ tự hết; tạo lại -> cờ trở lại', async () => {
    assert.equal((await call('DELETE', `/vet/absences/${absId}`, { token: vet1.token })).status, 200);
    assert.deepEqual(await flagged(), []);
    assert.equal((await overview()).needsReassignCount, 0);
    const again = await call('POST', '/vet/absences', { token: vet1.token, body: { from: TOMORROW, to: TOMORROW, mode: 'closed' } });
    absId = again.data.id;
    assert.deepEqual(await flagged(), expectIds(b1, b2, b5));
  });

  await t.test('cơ sở gỡ bác sĩ / gán bác sĩ khác -> cờ tự hết; phản hồi PATCH có cờ đúng', async () => {
    const rm = await assign(b5.id, null);
    assert.equal(rm.status, 200);
    assert.equal(rm.data.needsReassign, false);
    assert.equal(rm.data.vet, null);
    assert.deepEqual(await flagged(), expectIds(b1, b2));
    const re = await assign(b1.id, vet2.user.id);
    assert.equal(re.status, 200);
    assert.equal(re.data.needsReassign, false);
    assert.equal(re.data.vet.id, vet2.user.id);
    assert.deepEqual(await flagged(), [b2.id]);
    assert.equal((await list()).data.summary.needsReassign, 1);
    assert.equal((await assign(b2.id, vet2.user.id)).status, 200, 'VetId được ưu tiên hơn PreferredVetId');
    assert.deepEqual(await flagged(), []);
    assert.equal((await overview()).needsReassignCount, 0);
  });

  await t.test('không ghi thêm audit ngoài audit hiện có; audit không chứa lý do tự gõ / ghi chú', () => {
    const actions = new Set(state.auditLogs.map((l) => l.action));
    for (const a of actions) assert.ok(!/reassign|health/i.test(a), `không có audit mới: ${a}`);
    assertAuditClean(state, [REASON]);
    assert.ok(state.auditLogs.some((l) => l.action === 'vet_absence_add' && l.detail === null));
    assert.ok(row(b3.id));
  });
});

test('F-6 needsReassign: quá khứ / hủy / hoàn tất / vắng mặt / không bác sĩ không bật cờ', async (t) => {
  const { app, call, state, prov, vet1, cust, pet, book, row, confirm, assign } = await setup();
  t.after(app.close);
  const mk = async (time, date, status) => {
    const b = (await book(cust.token, pet.id, { time, date })).data;
    await confirm(b.id); await assign(b.id, vet1.user.id);
    row(b.id).status = status;
    row(b.id).date = date;
    return b;
  };
  const live = await mk('08:30', TOMORROW, 'confirmed');
  const todayB = await mk('09:30', TODAY === TOMORROW ? '2026-06-17' : TOMORROW, 'confirmed');
  row(todayB.id).date = TODAY; // đúng hôm nay vẫn tính (>= hôm nay)
  row(todayB.id).time = '19:30';
  const past = await mk('10:30', TOMORROW, 'confirmed'); row(past.id).date = '2026-06-10';
  const cancelled = await mk('14:00', TOMORROW, 'cancelled');
  const completed = await mk('15:30', TOMORROW, 'completed');
  const noShow = await mk('16:30', TOMORROW, 'no_show');
  const noVet = (await book(cust.token, pet.id, { time: '18:00' })).data;
  // lịch vắng dựng trực tiếp để phủ cả quá khứ (API chỉ cho phép từ hôm nay)
  state.vetAbsences.push({ id: crypto.randomUUID(), vetId: vet1.user.id, from: '2026-06-01', to: '2026-06-30', mode: 'closed', slots: [] });
  const r = await call('GET', '/provider/bookings?limit=50', { token: prov.token });
  const flags = Object.fromEntries(r.data.items.map((x) => [x.id, x.needsReassign]));
  assert.equal(flags[live.id], true);
  assert.equal(flags[todayB.id], true, 'ngày lịch = hôm nay vẫn tính');
  assert.equal(flags[past.id], false, 'quá khứ không tính');
  assert.equal(flags[cancelled.id], false);
  assert.equal(flags[completed.id], false);
  assert.equal(flags[noShow.id], false);
  assert.equal(flags[noVet.id], false);
  assert.equal(r.data.summary.needsReassign, 2);
});
