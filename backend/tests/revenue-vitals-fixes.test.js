'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { NOTIFICATION_TYPES, build } = require('../src/utils/notification-types');

const FRONTEND = path.resolve(__dirname, '../../frontend');
const uid = () => crypto.randomUUID();

test('Fix 1: Fmt.date tồn tại và khớp Fmt.dateShort; dashboard-customer & booking-flow dùng Fmt.dateShort', () => {
  const ctx = vm.createContext({ Intl, Date });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'js/utils/format.js'), 'utf8'), ctx);
  assert.equal(typeof ctx.Fmt.date, 'function');
  assert.equal(ctx.Fmt.date('2026-12-27'), '27/12/2026');
  assert.equal(ctx.Fmt.date('2026-12-27'), ctx.Fmt.dateShort('2026-12-27'));

  for (const rel of ['js/pages/dashboard-customer.js', 'js/pages/booking-flow.js']) {
    const src = fs.readFileSync(path.join(FRONTEND, rel), 'utf8');
    assert.ok(!/Fmt\.date\(/.test(src), `${rel} không được gọi Fmt.date(...) cũ`);
  }
});

test('Fix 2: thông báo nhắc tiêm & tái khám dùng linkUrl tương đối (không bắt đầu bằng /pages/)', () => {
  const petId = '6ea9ebc3-46c3-494d-a956-d67862a18fd3';
  const vac = build(NOTIFICATION_TYPES.HEALTH_VACCINE_DUE, { petId, petName: 'Đất Đen', whenText: '27/12/2026' });
  const fu = build(NOTIFICATION_TYPES.HEALTH_FOLLOWUP_DUE, { petId, petName: 'Đất Đen', whenText: '27/12/2026' });
  assert.equal(vac.linkUrl, `health-records.html?pet=${petId}`);
  assert.equal(fu.linkUrl, `booking.html?pet=${petId}`);
});

test('Feature: GET /provider/revenue lọc đúng theo ngày / tháng / quý, chỉ tính lịch completed và tách cơ sở', async (t) => {
  const app = await startTestApp({ now: '2026-12-24T03:00:00Z' });
  t.after(app.close);
  const { state } = app.testHelpers;

  state.providers.push({ id: 'rev-a', name: 'Clinic A', area: 'HN', isActive: true, isSample: false });
  state.providers.push({ id: 'rev-b', name: 'Clinic B', area: 'HN', isActive: true, isSample: false });
  const provA = { id: uid(), role: 'provider', providerId: 'rev-a', status: 'active', fullName: 'A', email: 'reva@test.vn', phone: '0911111111' };
  const cust = await app.registerCustomer();
  state.users.push(provA);
  const tokA = makeToken(provA, app.config);

  state.bookings.push(
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2026-12-05', time: '08:30', status: 'completed', priceVnd: 200000 },
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2026-12-05', time: '10:00', status: 'completed', priceVnd: 150000 },
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2026-12-24', time: '08:30', status: 'completed', priceVnd: 300000 },
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2026-12-24', time: '10:00', status: 'confirmed', priceVnd: 999000 },
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2026-12-24', time: '14:00', status: 'cancelled', priceVnd: 888000 },
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2026-03-10', time: '08:30', status: 'completed', priceVnd: 500000 },
    { id: uid(), providerId: 'rev-a', userId: cust.user.id, date: '2025-11-01', time: '08:30', status: 'completed', priceVnd: 400000 },
    { id: uid(), providerId: 'rev-b', userId: cust.user.id, date: '2026-12-24', time: '08:30', status: 'completed', priceVnd: 777000 }
  );

  // RBAC
  assert.equal((await app.call('GET', '/provider/revenue')).status, 401);
  assert.equal((await app.call('GET', '/provider/revenue', { token: cust.token })).status, 403);

  // Validation
  assert.equal((await app.call('GET', '/provider/revenue?period=week', { token: tokA })).status, 422);
  assert.equal((await app.call('GET', '/provider/revenue?period=day&month=13', { token: tokA })).status, 422);
  assert.equal((await app.call('GET', '/provider/revenue?period=month&year=1999', { token: tokA })).status, 422);

  // By day (2026-12)
  const dayRes = await app.call('GET', '/provider/revenue?period=day&year=2026&month=12', { token: tokA });
  assert.equal(dayRes.status, 200);
  assert.equal(dayRes.data.buckets.length, 31);
  assert.equal(dayRes.data.totalRevenueVnd, 650000);
  assert.equal(dayRes.data.completedCount, 3);
  assert.equal(dayRes.data.allTimeRevenueVnd, 1550000);
  assert.equal(dayRes.data.allTimeCompletedCount, 5);
  const dec05 = dayRes.data.buckets.find((b) => b.key === '2026-12-05');
  assert.equal(dec05.revenueVnd, 350000);
  assert.equal(dec05.completedCount, 2);

  // By month (2026)
  const monthRes = await app.call('GET', '/provider/revenue?period=month&year=2026', { token: tokA });
  assert.equal(monthRes.status, 200);
  assert.equal(monthRes.data.buckets.length, 12);
  assert.equal(monthRes.data.totalRevenueVnd, 1150000);
  assert.equal(monthRes.data.buckets[2].revenueVnd, 500000); // T3
  assert.equal(monthRes.data.buckets[11].revenueVnd, 650000); // T12

  // By quarter (2026)
  const qRes = await app.call('GET', '/provider/revenue?period=quarter&year=2026', { token: tokA });
  assert.equal(qRes.status, 200);
  assert.equal(qRes.data.buckets.length, 4);
  assert.equal(qRes.data.buckets[0].revenueVnd, 500000); // Q1
  assert.equal(qRes.data.buckets[1].revenueVnd, 0);      // Q2
  assert.equal(qRes.data.buckets[3].revenueVnd, 650000); // Q4
});

test('Feature: Bác sĩ ghi cân nặng & nhiệt độ sau khi xác nhận (cùng quy tắc với SOAP)', async (t) => {
  const app = await startTestApp({ now: '2026-12-23T03:00:00Z', env: { BOOKING_AUTO_ALLOCATE: 'true' } });
  t.after(app.close);
  const { state } = app.testHelpers;

  state.providers.push({ id: 'vit-p', name: 'Vit Clinic', area: 'HN', isActive: true, isSample: false });
  state.services.push({ id: 'vit-med', providerId: 'vit-p', category: 'medical', categoryLabel: 'medical', name: 'Khám', durationMinutes: 45, slotCapacity: 5, priceVnd: 200000, unit: 'lượt', active: true, isSample: false });
  const prov = { id: uid(), role: 'provider', providerId: 'vit-p', status: 'active', fullName: 'P', email: 'vp@t.vn', phone: '0921111111' };
  const vet1 = { id: uid(), role: 'vet', providerId: 'vit-p', status: 'active', fullName: 'BS 1', email: 'v1@t.vn', phone: '0921111112', orgLicenseExpiresOn: '2028-01-01' };
  const vet2 = { id: uid(), role: 'vet', providerId: 'vit-p', status: 'active', fullName: 'BS 2', email: 'v2@t.vn', phone: '0921111113', orgLicenseExpiresOn: '2028-01-01' };
  state.users.push(prov, vet1, vet2);
  state.vetFacilities.push({ vetId: vet1.id, providerId: 'vit-p', status: 'active', scheduleCustom: false });
  const tokP = makeToken(prov, app.config);
  const tokV1 = makeToken(vet1, app.config);
  const tokV2 = makeToken(vet2, app.config);

  const cust = await app.registerCustomer();
  const pet = await app.createPet(cust.token, { name: 'Đất Đen', weightKg: 8.0 });
  const b = await app.call('POST', '/bookings', {
    token: cust.token,
    body: { petId: pet.id, serviceId: 'vit-med', date: '2026-12-24', time: '08:30' }
  });
  assert.equal(b.status, 201);
  const bid = b.data.id;

  // Pending -> 409 invalid_transition
  const rPend = await app.call('POST', `/vet/bookings/${bid}/vitals`, { token: tokV1, body: { weightKg: 8.5, temperatureC: 38.6 } });
  assert.equal(rPend.status, 409);
  assert.equal(rPend.body.code, 'invalid_transition');

  // Confirm
  assert.equal((await app.call('PATCH', `/bookings/${bid}/confirm`, { token: tokP, body: {} })).status, 200);

  // Before appointment time -> 409 too_early
  const rEarly = await app.call('POST', `/vet/bookings/${bid}/vitals`, { token: tokV1, body: { weightKg: 8.5, temperatureC: 38.6 } });
  assert.equal(rEarly.status, 409);
  assert.equal(rEarly.body.code, 'too_early');

  // Advance clock past 08:30 VN (01:30Z)
  app.clock.current = new Date('2026-12-24T02:00:00Z');

  // Other vet -> 404
  assert.equal((await app.call('POST', `/vet/bookings/${bid}/vitals`, { token: tokV2, body: { weightKg: 8.5 } })).status, 404);

  // Validation errors
  assert.equal((await app.call('POST', `/vet/bookings/${bid}/vitals`, { token: tokV1, body: {} })).status, 422);
  assert.equal((await app.call('POST', `/vet/bookings/${bid}/vitals`, { token: tokV1, body: { temperatureC: 50 } })).status, 422);
  assert.equal((await app.call('POST', `/vet/bookings/${bid}/vitals`, { token: tokV1, body: { weightKg: 0 } })).status, 422);

  // Valid record (both weight & temperature)
  const ok = await app.call('POST', `/vet/bookings/${bid}/vitals`, {
    token: tokV1,
    body: { weightKg: 8.75, temperatureC: 38.6, measuredOn: '2026-12-24' }
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.data.weight.weightKg, 8.75);
  assert.equal(ok.data.temperature.temperatureC, 38.6);

  // Visible in vet detail & customer health-records
  const detail = await app.call('GET', `/vet/bookings/${bid}`, { token: tokV1 });
  assert.equal(detail.status, 200);
  assert.ok(detail.data.weights.some((w) => w.weightKg === 8.75));
  assert.ok(detail.data.temperatures.some((x) => x.temperatureC === 38.6));

  const hr = await app.call('GET', `/health-records?petId=${pet.id}`, { token: cust.token });
  assert.equal(hr.status, 200);
  assert.equal(hr.data.weightChart.canRender, true);
  assert.equal(hr.data.temperatures.length, 1);
  assert.equal(hr.data.temperatures[0].temperatureC, 38.6);

  // Blocks no-show once vitals recorded
  const ns = await app.call('PATCH', `/bookings/${bid}/no-show`, { token: tokP });
  assert.equal(ns.status, 409);
  assert.equal(ns.body.code, 'already_recorded');
});
