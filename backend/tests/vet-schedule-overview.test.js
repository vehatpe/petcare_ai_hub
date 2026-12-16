'use strict';

/**
 * F-8 — GET /vet/schedule/overview (chỉ đọc) + trường isActive của GET /vet/facilities + hàm model đọc theo lô.
 * Chạy qua harness (Express thật + DB giả). Đường SQL thật được kiểm ở smoke-vet-schedule.js (chủ dự án chạy).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { todayInTz, addDays } = require('../src/utils/time');
const { TIME_SLOTS } = require('../src/utils/validators');
const { T } = require('../src/models/db');
const createVetScheduleModel = require('../src/models/vet-schedule.model');
const createScheduleModel = require('../src/models/schedule.model');

const NOW = '2026-06-10T03:00:00.000Z';
const uid = (n) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
const SECRET_REASON = 'Lý do riêng tư không được lộ';

function mkProvider(id, name, extra = {}) {
  return { id, name, area: 'Quận 1', type: 'clinic', isActive: true, isSample: false, ...extra };
}

function mkVet(n, extra = {}) {
  return { id: uid(n), role: 'vet', status: 'active', fullName: `BS Tổng quan ${n}`, email: `ov${n}@f8.test`, phone: `09500000${String(n).padStart(2, '0')}`, providerId: null, ...extra };
}

function link(state, vet, providerId, decidedAt, extra = {}) {
  state.vetFacilities.push({ vetId: vet.id, providerId, status: 'active', scheduleCustom: false, requestedAt: '2026-04-01T00:00:00.000Z', decidedAt, ...extra });
}

async function setup(t) {
  const app = await startTestApp({ now: NOW });
  t.after(() => app.close());
  const tok = (u) => makeToken(u, app.config);
  const get = (u) => app.call('GET', '/vet/schedule/overview', { token: u ? tok(u) : undefined });
  return { app, state: app.testHelpers.state, tok, get, today: todayInTz(new Date(NOW), app.config.timezone) };
}

const day = (facility, key, wd) => facility[key].find((d) => d.weekday === wd).slots;

test('F-8 overview: không token → 401; khách/cơ sở → 403', async (t) => {
  const { app, state, tok } = await setup(t);
  const prov = { id: uid(90), role: 'provider', status: 'active', fullName: 'CS', email: 'cs@f8.test', phone: '0950000090', providerId: 'f8-p' };
  const cust = { id: uid(91), role: 'customer', status: 'active', fullName: 'Khách', email: 'kh@f8.test', phone: '0950000091', providerId: null };
  state.providers.push(mkProvider('f8-p', 'CS'));
  state.users.push(prov, cust);
  assert.equal((await app.call('GET', '/vet/schedule/overview')).status, 401);
  assert.equal((await app.call('GET', '/vet/schedule/overview', { token: tok(cust) })).status, 403);
  assert.equal((await app.call('GET', '/vet/schedule/overview', { token: tok(prov) })).status, 403);
});

test('F-8 overview: 0 cơ sở → 200 { facilities: [], absences: [] } (bác sĩ độc lập và bác sĩ có cơ sở chính nhưng chưa liên kết active)', async (t) => {
  const { state, get } = await setup(t);
  const independent = mkVet(1);
  state.users.push(independent);
  const res = await get(independent);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { facilities: [], absences: [] });

  // Liên kết pending/rejected không được tính.
  state.providers.push(mkProvider('f8-pend', 'Chờ duyệt'), mkProvider('f8-rej', 'Bị từ chối'));
  state.vetFacilities.push(
    { vetId: independent.id, providerId: 'f8-pend', status: 'pending', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: null },
    { vetId: independent.id, providerId: 'f8-rej', status: 'rejected', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-02T00:00:00.000Z' }
  );
  const again = await get(independent);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, { facilities: [], absences: [] });
});

test('F-8 overview: 1 cơ sở (chính), theo lịch cơ sở → weekly = openWeekly = đủ 7 ngày × 8 khung theo thứ tự TIME_SLOTS', async (t) => {
  const { state, get } = await setup(t);
  state.providers.push(mkProvider('f8-one', 'Phòng khám Một'));
  const vet = mkVet(2, { providerId: 'f8-one' });
  state.users.push(vet);
  link(state, vet, 'f8-one', '2026-05-01T00:00:00.000Z');
  const res = await get(vet);
  assert.equal(res.status, 200);
  assert.equal(res.data.facilities.length, 1);
  const f = res.data.facilities[0];
  assert.deepEqual(Object.keys(f).sort(), ['custom', 'isPrimary', 'name', 'openWeekly', 'providerId', 'weekly', 'workMode']);
  assert.equal(f.providerId, 'f8-one');
  assert.equal(f.name, 'Phòng khám Một');
  assert.equal(f.isPrimary, true);
  assert.equal(f.custom, false);
  assert.equal(f.weekly.length, 7);
  assert.deepEqual(f.weekly.map((d) => d.weekday), [1, 2, 3, 4, 5, 6, 7]);
  for (let wd = 1; wd <= 7; wd += 1) {
    assert.deepEqual(day(f, 'weekly', wd), TIME_SLOTS);
    assert.deepEqual(day(f, 'openWeekly', wd), TIME_SLOTS);
  }
  assert.deepEqual(res.data.absences, []);
});

test('F-8 overview: 2 và 3 cơ sở; isPrimary đúng; bác sĩ độc lập không có cơ sở chính', async (t) => {
  const { state, get } = await setup(t);
  state.providers.push(mkProvider('f8-a', 'A'), mkProvider('f8-b', 'B'), mkProvider('f8-c', 'C'));
  const vetPrimary = mkVet(3, { providerId: 'f8-a' });
  const vetIndep = mkVet(4);
  state.users.push(vetPrimary, vetIndep);
  link(state, vetPrimary, 'f8-a', '2026-05-01T00:00:00.000Z');
  link(state, vetPrimary, 'f8-b', '2026-05-02T00:00:00.000Z');
  link(state, vetIndep, 'f8-a', '2026-05-01T00:00:00.000Z');
  link(state, vetIndep, 'f8-b', '2026-05-02T00:00:00.000Z');
  link(state, vetIndep, 'f8-c', '2026-05-03T00:00:00.000Z');

  const two = await get(vetPrimary);
  assert.equal(two.status, 200);
  assert.deepEqual(two.data.facilities.map((f) => [f.providerId, f.isPrimary]), [['f8-a', true], ['f8-b', false]]);

  const three = await get(vetIndep);
  assert.equal(three.status, 200);
  assert.deepEqual(three.data.facilities.map((f) => [f.providerId, f.isPrimary]), [['f8-a', false], ['f8-b', false], ['f8-c', false]]);
});

test('F-8 overview: thứ tự theo DecidedAt rồi ProviderId, ổn định giữa hai lần gọi (kể cả đảo thứ tự dữ liệu)', async (t) => {
  const { state, get } = await setup(t);
  // Tên/ID cố ý ngược thứ tự thời gian để chứng tỏ không sắp theo tên hay theo id khi DecidedAt khác nhau.
  state.providers.push(mkProvider('z-first', 'Zeta'), mkProvider('m-second', 'Mu'), mkProvider('a-third', 'Alpha'), mkProvider('b-tie', 'Beta'), mkProvider('c-tie', 'Gamma'));
  const vet = mkVet(5);
  state.users.push(vet);
  link(state, vet, 'a-third', '2026-05-03T00:00:00.000Z');
  link(state, vet, 'c-tie', '2026-05-04T00:00:00.000Z');
  link(state, vet, 'z-first', '2026-05-01T00:00:00.000Z');
  link(state, vet, 'b-tie', '2026-05-04T00:00:00.000Z');
  link(state, vet, 'm-second', '2026-05-02T00:00:00.000Z');

  const expected = ['z-first', 'm-second', 'a-third', 'b-tie', 'c-tie'];
  const first = await get(vet);
  assert.deepEqual(first.data.facilities.map((f) => f.providerId), expected);
  state.vetFacilities.reverse();
  const second = await get(vet);
  assert.deepEqual(second.data.facilities.map((f) => f.providerId), expected);
  assert.deepEqual(second.data, first.data);
});

test('F-8 overview: custom true/false; weekly = lịch hiệu lực GIAO giờ mở cửa; openWeekly = giờ mở cửa', async (t) => {
  const { state, get } = await setup(t);
  // Cơ sở X có lịch riêng: thứ Hai chỉ mở 07:00 và 08:30; các ngày khác đóng.
  state.providers.push(mkProvider('f8-x', 'Cơ sở X', { scheduleCustom: true }), mkProvider('f8-y', 'Cơ sở Y'));
  state.providerSchedules.push(
    { providerId: 'f8-x', weekday: 1, slotTime: '07:00' },
    { providerId: 'f8-x', weekday: 1, slotTime: '08:30' }
  );
  const vet = mkVet(6);
  state.users.push(vet);
  // Tại X bác sĩ chọn lịch riêng: 07:00 (trong giờ mở), 14:00 (NGOÀI giờ mở), và thứ Ba 07:00 (cơ sở đóng cả ngày).
  link(state, vet, 'f8-x', '2026-05-01T00:00:00.000Z', { scheduleCustom: true });
  state.vetSchedules.push(
    { vetId: vet.id, providerId: 'f8-x', weekday: 1, slotTime: '14:00' },
    { vetId: vet.id, providerId: 'f8-x', weekday: 1, slotTime: '07:00' },
    { vetId: vet.id, providerId: 'f8-x', weekday: 2, slotTime: '07:00' }
  );
  // Tại Y bác sĩ theo lịch cơ sở (Y mở đủ).
  link(state, vet, 'f8-y', '2026-05-02T00:00:00.000Z');

  const res = await get(vet);
  assert.equal(res.status, 200);
  const [x, y] = res.data.facilities;
  assert.equal(x.providerId, 'f8-x');
  assert.equal(x.custom, true);
  assert.deepEqual(day(x, 'openWeekly', 1), ['07:00', '08:30']);
  assert.deepEqual(day(x, 'openWeekly', 2), []);
  assert.deepEqual(day(x, 'weekly', 1), ['07:00'], 'ô 14:00 nằm ngoài giờ mở cửa KHÔNG được có trong weekly');
  assert.deepEqual(day(x, 'weekly', 2), [], 'cơ sở đóng cả ngày thứ Ba → weekly rỗng dù bác sĩ đã bật');
  assert.deepEqual(day(x, 'weekly', 3), []);

  assert.equal(y.providerId, 'f8-y');
  assert.equal(y.custom, false);
  assert.deepEqual(day(y, 'weekly', 1), TIME_SLOTS);
  assert.deepEqual(day(y, 'openWeekly', 1), TIME_SLOTS);
});

test('F-8 overview: theo lịch cơ sở (custom:false) tại cơ sở đóng một phần → weekly bằng đúng giờ mở cửa', async (t) => {
  const { state, get } = await setup(t);
  state.providers.push(mkProvider('f8-part', 'Chỉ mở sáng', { scheduleCustom: true }));
  state.providerSchedules.push({ providerId: 'f8-part', weekday: 3, slotTime: '10:00' });
  const vet = mkVet(7);
  state.users.push(vet);
  link(state, vet, 'f8-part', '2026-05-01T00:00:00.000Z');
  const res = await get(vet);
  const f = res.data.facilities[0];
  assert.equal(f.custom, false);
  assert.deepEqual(day(f, 'weekly', 3), ['10:00']);
  assert.deepEqual(day(f, 'openWeekly', 3), ['10:00']);
  assert.deepEqual(day(f, 'weekly', 1), []);
});

test('F-8 overview: cơ sở IsActive = 0 bị loại; liên kết active nhưng không có hàng lịch bác sĩ → custom:false', async (t) => {
  const { state, get } = await setup(t);
  state.providers.push(mkProvider('f8-on', 'Đang mở'), mkProvider('f8-off', 'Bị khóa', { isActive: false }));
  const vet = mkVet(8);
  state.users.push(vet);
  link(state, vet, 'f8-on', '2026-05-01T00:00:00.000Z');
  link(state, vet, 'f8-off', '2026-05-02T00:00:00.000Z', { scheduleCustom: true });
  const res = await get(vet);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.facilities.map((f) => f.providerId), ['f8-on']);
  assert.equal(res.data.facilities[0].custom, false);

  // Chỉ còn cơ sở bị khóa → danh sách rỗng (200, không 404).
  state.providers.find((p) => p.id === 'f8-on').isActive = false;
  const none = await get(vet);
  assert.equal(none.status, 200);
  assert.deepEqual(none.data, { facilities: [], absences: [] });
});

test('F-8 overview: absences chỉ có khoảng ngày + chế độ, không lý do/khung giờ; bỏ lịch vắng đã qua', async (t) => {
  const { state, get, today } = await setup(t);
  state.providers.push(mkProvider('f8-abs', 'Cơ sở vắng'));
  const vet = mkVet(9);
  state.users.push(vet);
  link(state, vet, 'f8-abs', '2026-05-01T00:00:00.000Z');
  const d1 = addDays(today, 2);
  const d2 = addDays(today, 4);
  const past = addDays(today, -3);
  state.vetAbsences.push(
    { id: 'ab-1', vetId: vet.id, from: d1, to: d2, mode: 'closed', slots: [], reason: SECRET_REASON },
    { id: 'ab-2', vetId: vet.id, from: d2, to: d2, mode: 'custom', slots: ['14:00', '15:30'], reason: SECRET_REASON },
    { id: 'ab-3', vetId: vet.id, from: past, to: past, mode: 'closed', slots: [], reason: SECRET_REASON }
  );
  const res = await get(vet);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.absences, [
    { fromDate: d1, toDate: d2, mode: 'closed' },
    { fromDate: d2, toDate: d2, mode: 'custom' }
  ]);
  for (const a of res.data.absences) {
    assert.deepEqual(Object.keys(a).sort(), ['fromDate', 'mode', 'toDate'], 'chỉ khoảng ngày + chế độ');
  }
  assert.ok(!JSON.stringify(res.body).includes(SECRET_REASON), 'không được lộ lý do vắng');
});

test('F-8 overview: không lộ lịch/liên kết/lịch vắng của bác sĩ khác', async (t) => {
  const { state, get, today } = await setup(t);
  state.providers.push(mkProvider('f8-shared', 'Dùng chung', { scheduleCustom: true }), mkProvider('f8-only-other', 'Chỉ bác sĩ kia'));
  state.providerSchedules.push({ providerId: 'f8-shared', weekday: 1, slotTime: '07:00' }, { providerId: 'f8-shared', weekday: 1, slotTime: '08:30' });
  const me = mkVet(10);
  const other = mkVet(11);
  state.users.push(me, other);
  link(state, me, 'f8-shared', '2026-05-01T00:00:00.000Z');
  link(state, other, 'f8-shared', '2026-05-01T00:00:00.000Z', { scheduleCustom: true });
  link(state, other, 'f8-only-other', '2026-05-02T00:00:00.000Z');
  state.vetSchedules.push({ vetId: other.id, providerId: 'f8-shared', weekday: 1, slotTime: '08:30' });
  state.vetAbsences.push({ id: 'ab-other', vetId: other.id, from: addDays(today, 1), to: addDays(today, 1), mode: 'closed', slots: [], reason: SECRET_REASON });

  const res = await get(me);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.facilities.map((f) => f.providerId), ['f8-shared']);
  const shared = res.data.facilities[0];
  assert.equal(shared.custom, false, 'lịch riêng của bác sĩ khác không ảnh hưởng tôi');
  assert.deepEqual(day(shared, 'weekly', 1), ['07:00', '08:30']);
  assert.deepEqual(res.data.absences, []);
  assert.ok(!JSON.stringify(res.body).includes('f8-only-other'));
});

test('F-8 overview: số lời gọi model KHÔNG đổi giữa 1 và 3 cơ sở; không gọi hàm theo từng cơ sở', async (t) => {
  const { app, state, get } = await setup(t);
  const { callCounts, resetCallCounts } = app.testHelpers;
  state.providers.push(mkProvider('f8-n1', 'N1'), mkProvider('f8-n2', 'N2', { scheduleCustom: true }), mkProvider('f8-n3', 'N3'));
  state.providerSchedules.push({ providerId: 'f8-n2', weekday: 1, slotTime: '07:00' });
  const vet1 = mkVet(12);
  const vet3 = mkVet(13);
  state.users.push(vet1, vet3);
  link(state, vet1, 'f8-n1', '2026-05-01T00:00:00.000Z');
  link(state, vet3, 'f8-n1', '2026-05-01T00:00:00.000Z');
  link(state, vet3, 'f8-n2', '2026-05-02T00:00:00.000Z', { scheduleCustom: true });
  link(state, vet3, 'f8-n3', '2026-05-03T00:00:00.000Z');
  state.vetSchedules.push({ vetId: vet3.id, providerId: 'f8-n2', weekday: 1, slotTime: '07:00' });

  const snapshot = () => ({ ...callCounts });
  resetCallCounts();
  const r1 = await get(vet1);
  assert.equal(r1.status, 200);
  assert.equal(r1.data.facilities.length, 1);
  const c1 = snapshot();
  resetCallCounts();
  const r3 = await get(vet3);
  assert.equal(r3.status, 200);
  assert.equal(r3.data.facilities.length, 3);
  const c3 = snapshot();

  assert.deepEqual(c3, c1, 'số lời gọi model phải bằng nhau với 1 và 3 cơ sở');
  assert.equal(c3['vetFacilities.listActiveByVet'], 1);
  assert.equal(c3['vetSchedule.getForVetFacilities'], 1);
  assert.equal(c3['schedule.getForProviders'], 1);
  assert.equal(c3['vetSchedule.listAbsenceRanges'], 1);
  assert.equal(c3['vetSchedule.getForVetFacility'], undefined, 'cấm gọi getForVetFacility trong vòng lặp');
  assert.equal(c3['schedule.getForProvider'], undefined, 'cấm gọi getForProvider trong vòng lặp');
});

test('F-8 overview: chỉ đọc — không ghi audit, không đổi dữ liệu', async (t) => {
  const { state, get } = await setup(t);
  state.providers.push(mkProvider('f8-ro', 'Chỉ đọc'));
  const vet = mkVet(14);
  state.users.push(vet);
  link(state, vet, 'f8-ro', '2026-05-01T00:00:00.000Z');
  const before = JSON.stringify({ a: state.auditLogs, v: state.vetFacilities, s: state.vetSchedules, ab: state.vetAbsences });
  assert.equal((await get(vet)).status, 200);
  assert.equal(JSON.stringify({ a: state.auditLogs, v: state.vetFacilities, s: state.vetSchedules, ab: state.vetAbsences }), before);
});

test('F-8 GET /vet/facilities: DTO có thêm isActive (boolean), giữ nguyên các trường cũ', async (t) => {
  const { app, state, tok } = await setup(t);
  state.providers.push(mkProvider('f8-fa', 'Mở'), mkProvider('f8-fb', 'Khóa', { isActive: false }));
  const vet = mkVet(15, { providerId: 'f8-fa' });
  state.users.push(vet);
  link(state, vet, 'f8-fa', '2026-05-01T00:00:00.000Z');
  link(state, vet, 'f8-fb', '2026-05-02T00:00:00.000Z');
  const res = await app.call('GET', '/vet/facilities', { token: tok(vet) });
  assert.equal(res.status, 200);
  const byId = Object.fromEntries(res.data.map((r) => [r.providerId, r]));
  assert.equal(byId['f8-fa'].isActive, true);
  assert.equal(byId['f8-fb'].isActive, false);
  for (const row of res.data) {
    assert.equal(typeof row.isActive, 'boolean');
    for (const k of ['providerId', 'providerName', 'status', 'isPrimary', 'requestedAt', 'decidedAt']) assert.ok(k in row, `thiếu ${k}`);
  }
});

// ---------- Model thật với db giả: số truy vấn, tham số có kiểu, không nối chuỗi ----------

function stubDb(handler) {
  const calls = [];
  return {
    calls,
    async query(text, params) {
      calls.push({ text, params });
      return handler(text, params);
    }
  };
}

test('F-8 model vetSchedule.getForVetFacilities: 2 truy vấn, IN dựng @p0..@pN, ProviderId bind VarChar(50), VetId bind guid', async () => {
  const db = stubDb((text) => (/FROM dbo\.Vet_Facilities/.test(text)
    ? [{ ProviderId: 'p1', ScheduleCustom: true }, { ProviderId: 'p2', ScheduleCustom: false }, { ProviderId: 'p3', ScheduleCustom: true }]
    : [
      { ProviderId: 'p1', Weekday: 1, SlotTime: '07:00' },
      { ProviderId: 'p2', Weekday: 1, SlotTime: '08:30' }, // p2 không custom → bỏ
      { ProviderId: 'p3', Weekday: 2, SlotTime: '14:00' }
    ]));
  const model = createVetScheduleModel(db);
  const map = await model.getForVetFacilities(uid(1), ['p1', 'p2', 'p3', 'p1', '', null]);
  assert.equal(db.calls.length, 2);
  for (const c of db.calls) {
    assert.ok(c.text.includes('IN (@p0, @p1, @p2)'), c.text);
    assert.deepEqual(Object.keys(c.params).sort(), ['p0', 'p1', 'p2', 'vetId']);
    assert.equal(c.params.vetId[0], T.guid);
    assert.equal(c.params.vetId[1], uid(1));
    assert.deepEqual(c.params.p0[0], T.vstr(50));
    assert.deepEqual([c.params.p0[1], c.params.p1[1], c.params.p2[1]], ['p1', 'p2', 'p3']);
    assert.ok(!c.text.includes("'p1'") && !c.text.includes(uid(1)), 'không nối giá trị vào câu SQL');
  }
  assert.deepEqual(map.get('p1'), { custom: true, weeklyRows: [{ Weekday: 1, SlotTime: '07:00' }] });
  assert.deepEqual(map.get('p2'), { custom: false, weeklyRows: [] });
  assert.deepEqual(map.get('p3'), { custom: true, weeklyRows: [{ Weekday: 2, SlotTime: '14:00' }] });
  assert.equal(map.has('p9'), false);

  const empty = await model.getForVetFacilities(uid(1), []);
  assert.equal(empty.size, 0);
  assert.equal(db.calls.length, 2, 'danh sách rỗng không truy vấn');
});

test('F-8 model vetSchedule.getForVetFacilities: không cơ sở custom → chỉ 1 truy vấn', async () => {
  const db = stubDb(() => [{ ProviderId: 'p1', ScheduleCustom: false }]);
  const map = await createVetScheduleModel(db).getForVetFacilities(uid(1), ['p1']);
  assert.equal(db.calls.length, 1);
  assert.deepEqual(map.get('p1'), { custom: false, weeklyRows: [] });
});

test('F-8 model schedule.getForProviders: 2 truy vấn, IN dựng @p0..@pN, ProviderId bind VarChar(50)', async () => {
  const db = stubDb((text) => (/FROM dbo\.Providers/.test(text)
    ? [{ ProviderId: 'p1', ScheduleCustom: true }, { ProviderId: 'p2', ScheduleCustom: false }]
    : [{ ProviderId: 'p1', Weekday: 3, SlotTime: '10:00' }, { ProviderId: 'p2', Weekday: 3, SlotTime: '07:00' }]));
  const model = createScheduleModel(db);
  const map = await model.getForProviders(['p1', 'p2', 'p1'], '2026-06-10');
  assert.equal(db.calls.length, 2);
  for (const c of db.calls) {
    assert.ok(c.text.includes('IN (@p0, @p1)'), c.text);
    assert.deepEqual(Object.keys(c.params).sort(), ['p0', 'p1']);
    assert.deepEqual(c.params.p0[0], T.vstr(50));
  }
  assert.deepEqual(map.get('p1'), { custom: true, weeklyRows: [{ Weekday: 3, SlotTime: '10:00' }] });
  assert.deepEqual(map.get('p2'), { custom: false, weeklyRows: [] });
  assert.equal((await model.getForProviders([])).size, 0);
});
