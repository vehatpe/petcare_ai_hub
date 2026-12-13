'use strict';

// R1 — hợp đồng giao diện (script thật + app thật + DB giả, không giả Toast/Fmt/Panel):
//  - provider-bookings: huy hiệu "Chưa có bác sĩ", bộ lọc nhanh awaitingVet, Toast cảnh báo khi tự gán không được;
//  - customer-dashboard: dòng "Cơ sở đang sắp xếp bác sĩ" chỉ khi awaitingVet; nút hủy khi cơ sở tạm ngừng.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startTestApp } = require('./helpers/harness');
const { openPage } = require('./helpers/page-dom');

const NOW_ISO = '2026-06-15T03:00:00.000Z';
const NOW = new Date(NOW_ISO);
const TODAY = '2026-06-15';
const dayPlus = (n) => new Date(Date.UTC(2026, 5, 15 + n)).toISOString().slice(0, 10);

async function setup(opts = {}) {
  const app = await startTestApp({ now: NOW_ISO, ...opts });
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
  state.services.push(mkSvc('sv-med', 'fac-a', 'medical'), mkSvc('sv-groom', 'fac-a', 'grooming'), mkSvc('sv-med-b', 'fac-b', 'medical'));
  async function staff(role, providerId, fullName) {
    seq += 1;
    const id = crypto.randomUUID();
    const email = `r1-${role}-${seq}@clinic.vn`;
    await app.testHelpers.addStaff(role, { id, email, phone: `09770000${String(seq).padStart(2, '0')}`, fullName, passwordHash: pwHash });
    const u = state.users.find((x) => x.id === id);
    u.providerId = providerId;
    u.status = 'active';
    const login = await call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } });
    return { token: login.data.token, user: login.data.user };
  }
  const prov = await staff('provider', 'fac-a', 'Chủ A');
  const prov2 = await staff('provider', 'fac-a', 'Quản lý A');
  const provB = await staff('provider', 'fac-b', 'Chủ B');
  const vet1 = await staff('vet', 'fac-a', 'BS Một');
  const admin = await app.loginStaff('admin');
  const cust = await app.registerCustomer({ phone: '0909123456' });
  const cust2 = await app.registerCustomer();
  const pet = await app.createPet(cust.token, { name: 'Milu' });
  const pet2 = await app.createPet(cust2.token, { name: 'Bông' });
  const book = (token, petId, over = {}) => call('POST', '/bookings', {
    token, body: { petId, serviceId: 'sv-med', date: dayPlus(1), time: '07:00', ...over }
  });
  const row = (id) => state.bookings.find((b) => b.id === id);
  const confirm = (id, token = prov.token) => call('PATCH', `/bookings/${id}/confirm`, { token });
  const assign = (id, vetId) => call('PATCH', `/bookings/${id}/vet`, { token: prov.token, body: { vetId } });
  const cancel = (id, token = cust.token, body = {}) => call('PATCH', `/bookings/${id}/cancel`, { token, body });
  const suspend = () => { state.providers.find((p) => p.id === 'fac-a').isActive = false; };
  return { app, call, state, prov, prov2, provB, vet1, admin, cust, cust2, pet, pet2, book, row, confirm, assign, cancel, suspend };
}


const WARN_MSG = 'Đã xác nhận nhưng chưa gán được bác sĩ khách đề nghị — hãy gán bác sĩ cho lịch này.';
const AWAIT_LINE = 'Cơ sở đang sắp xếp bác sĩ cho lịch này.';

test('R1 provider-bookings: huy hiệu, bộ lọc nhanh và Toast vetAutoAssign', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const session = { token: w.prov.token, user: w.prov.user };
  const open = (search) => openPage(w.app, { html: 'provider-bookings.html', session, search, now: NOW });

  const med = await w.book(w.cust.token, w.pet.id, { time: '07:00' });
  const medVet = await w.book(w.cust.token, w.pet.id, { time: '08:30' });
  const groom = await w.book(w.cust2.token, w.pet2.id, { serviceId: 'sv-groom', time: '07:00', healthDeclaration: true });
  for (const b of [med, medVet, groom]) assert.equal(b.status, 201, JSON.stringify(b.data));
  await w.confirm(med.data.id);
  await w.confirm(medVet.data.id);
  await w.assign(medVet.data.id, w.vet1.user.id);
  await w.confirm(groom.data.id);

  await t.test('huy hiệu "Chưa có bác sĩ" chỉ hiện ở lịch awaitingVet; nút lọc nhanh hiện số thật', async () => {
    const page = await open('?from=2026-06-15');
    const html = page.el('providerBookingList').innerHTML;
    assert.equal((html.match(/Chưa có bác sĩ/g) || []).length, 1, 'đúng một huy hiệu (lịch y tế đã xác nhận, chưa gắn bác sĩ)');
    assert.match(page.el('quickAwaitingVetBtn').textContent, /^Chưa có bác sĩ \(1\)$/);
  });

  await t.test('bộ lọc nhanh gửi awaitingVet=1 và ?awaitingVet=1 trên URL được đọc khi tải', async () => {
    const page = await open('?awaitingVet=1');
    const list = page.getCalls('GET', '/provider/bookings');
    assert.equal(list.length, 1);
    assert.match(list[0].url, /awaitingVet=1/);
    assert.equal(page.el('quickAwaitingVetBtn').getAttribute('aria-pressed'), 'true');
    const html = page.el('providerBookingList').innerHTML;
    assert.equal((html.match(/data-id="/g) || []).length > 0, true);
    assert.ok(html.includes(med.data.id) || html.includes(String(med.data.code)));
    assert.ok(!html.includes(String(medVet.data.code)), 'lịch đã có bác sĩ không nằm trong bộ lọc');
  });

  await t.test('không có lịch awaitingVet: không huy hiệu', async () => {
    await w.assign(med.data.id, w.vet1.user.id).catch(() => {});
    w.state.bookings.find((b) => b.id === med.data.id).vetId = w.vet1.user.id;
    const page = await open('?from=2026-06-15');
    assert.ok(!page.el('providerBookingList').innerHTML.includes('Chưa có bác sĩ'));
    assert.match(page.el('quickAwaitingVetBtn').textContent, /\(0\)$/);
  });

  await t.test('Toast: unavailable/failed -> cảnh báo; assigned -> như cũ; not_requested -> "Đã xác nhận"', async () => {
    const cases = [];
    // unavailable: CCHN bác sĩ hết hạn
    const b1 = await w.book(w.cust.token, w.pet.id, { preferredVetId: w.vet1.user.id, time: '10:00', date: dayPlus(2) });
    w.state.users.find((u) => u.id === w.vet1.user.id).orgLicenseExpiresOn = '2026-06-01';
    cases.push([b1.data.id, 'unavailable']);
    const p1 = await open('?from=2026-06-15');
    p1.click('providerBookingList', 'confirm', { id: b1.data.id });
    await p1.settle(200);
    w.state.users.find((u) => u.id === w.vet1.user.id).orgLicenseExpiresOn = null;
    assert.ok(p1.toastMessages().includes(WARN_MSG), JSON.stringify(p1.toastMessages()));
    assert.equal(w.row(b1.data.id).status, 'confirmed');

    // failed: lỗi lạ
    const b2 = await w.book(w.cust.token, w.pet.id, { preferredVetId: w.vet1.user.id, time: '14:00', date: dayPlus(3) });
    const vs = w.app.models.vetSchedule;
    const real = vs.getVetAvailabilityData;
    const p2 = await open('?from=2026-06-15');
    vs.getVetAvailabilityData = async () => { throw new Error('boom'); };
    p2.click('providerBookingList', 'confirm', { id: b2.data.id });
    await p2.settle(200);
    vs.getVetAvailabilityData = real;
    assert.ok(p2.toastMessages().includes(WARN_MSG));

    // assigned
    const b3 = await w.book(w.cust.token, w.pet.id, { preferredVetId: w.vet1.user.id, time: '15:30', date: dayPlus(4) });
    const p3 = await open('?from=2026-06-15');
    p3.click('providerBookingList', 'confirm', { id: b3.data.id });
    await p3.settle(200);
    assert.ok(!p3.toastMessages().includes(WARN_MSG));
    assert.ok(p3.toastTitles().some((x) => /Đã xác nhận và gán bác sĩ/.test(x)), JSON.stringify(p3.toastTitles()));

    // not_requested
    const b4 = await w.book(w.cust2.token, w.pet2.id, { time: '17:00', date: dayPlus(4) });
    const p4 = await open('?from=2026-06-15');
    p4.click('providerBookingList', 'confirm', { id: b4.data.id });
    await p4.settle(200);
    assert.ok(!p4.toastMessages().includes(WARN_MSG));
    assert.ok(p4.toastTitles().includes('Đã xác nhận'));
  });
});

test('R1 customer-dashboard: dòng "đang sắp xếp bác sĩ" trung thực và hủy lịch khi cơ sở tạm ngừng', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const session = { token: w.cust.token, user: w.cust.user };
  const open = () => openPage(w.app, { html: 'customer-dashboard.html', session, now: NOW });

  const med = await w.book(w.cust.token, w.pet.id, { time: '07:00' });
  const pendingMed = await w.book(w.cust.token, w.pet.id, { time: '08:30' });
  assert.equal(med.status, 201);
  await w.confirm(med.data.id);

  await t.test('chỉ lịch awaitingVet có dòng; lịch pending không có', async () => {
    const page = await open();
    const html = page.el('bookingList').innerHTML;
    assert.equal((html.split(AWAIT_LINE).length - 1), 1);
    assert.ok(html.includes(pendingMed.data.code || pendingMed.data.id));
  });

  await t.test('đã gắn bác sĩ -> dòng biến mất', async () => {
    w.state.bookings.find((b) => b.id === med.data.id).vetId = w.vet1.user.id;
    const page = await open();
    assert.ok(!page.el('bookingList').innerHTML.includes(AWAIT_LINE));
  });

  await t.test('lịch confirmed sát giờ: cơ sở hoạt động -> không nút hủy; cơ sở tạm ngừng -> có nút hủy + ghi chú', async () => {
    const row = w.state.bookings.find((b) => b.id === med.data.id);
    row.date = TODAY;
    row.time = '10:00';
    let page = await open();
    assert.ok(!page.el('bookingList').innerHTML.includes(`data-cancel-booking="${med.data.id}"`));
    w.suspend();
    page = await open();
    const html = page.el('bookingList').innerHTML;
    assert.ok(html.includes(`data-cancel-booking="${med.data.id}"`));
    assert.ok(html.includes('Cơ sở tạm ngừng hoạt động — bạn có thể hủy lịch này.'));
  });
});
