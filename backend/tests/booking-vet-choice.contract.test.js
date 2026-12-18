'use strict';

/**
 * B2-FE — Contract: khách chọn bác sĩ (booking.html), thẻ lịch khách (customer-dashboard.html),
 * provider thấy bác sĩ khách chọn (provider-bookings.html). Script thật + app thật + DB giả (QUY TẮC 11, 13e).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage } = require('./helpers/page-dom');
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const XSS_NAME = '<img src=x onerror=alert(1)>';

test('B2-FE booking vet choice + provider contract (e,f,g,h)', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  const d = addDays(today, 2);
  const d3 = addDays(today, 4);
  const dP = addDays(today, 6);
  const dQ = addDays(today, 7);
  const dX = addDays(today, 8);

  state.providers.push(
    { id: 'p-bv-1', name: 'Phòng khám Một', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false },
    { id: 'p-bv-2', name: 'Phòng khám Không BS', area: 'Quận 2', type: 'clinic', isActive: true, isSample: false },
    { id: 'p-bv-s', name: 'Cơ sở mẫu', area: 'Quận 3', type: 'clinic', isActive: true, isSample: true }
  );
  const mkSvc = (id, providerId, extra = {}) => ({ id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name: `Dịch vụ ${id}`, priceVnd: 100000, unit: 'lượt', slotCapacity: 3, durationMinutes: 90, isSample: false, active: true, ...extra });
  state.services.push(mkSvc('s-bv-1', 'p-bv-1'), mkSvc('s-bv-2', 'p-bv-2'), mkSvc('s-bv-s', 'p-bv-s', { isSample: true }));
  const mkUser = (n, role, extra = {}) => ({
    id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `bv${n}@b2fe.test`, phone: `09300000${String(n).padStart(2, '0')}`, providerId: null, ...extra
  });
  const prov1 = mkUser(1, 'provider', { providerId: 'p-bv-1' });
  const vetA = mkUser(2, 'vet', { providerId: 'p-bv-1', fullName: 'BS Một', specialty: 'Khám bệnh', experienceYears: 5, qualifications: 'Thạc sĩ Thú y', bio: 'Tận tâm với nghề' });
  const vetB = mkUser(3, 'vet', { providerId: 'p-bv-1', fullName: 'BS Hai' });
  const vetC = mkUser(4, 'vet', { providerId: 'p-bv-1', fullName: 'BS Ba' });
  const vetX = mkUser(5, 'vet', { providerId: 'p-bv-1', fullName: XSS_NAME });
  state.users.push(prov1, vetA, vetB, vetC, vetX);
  const tok = (u) => makeToken(u, app.config);
  for (const v of [vetA, vetB, vetC, vetX]) {
    state.vetFacilities.push({ vetId: v.id, providerId: 'p-bv-1', status: 'active', workMode: 'shift', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  }

  // vetA: lịch riêng chỉ làm 07:00 vào thứ của ngày d  → các khung khác là vet_off
  const put = await app.call('PUT', '/vet/schedule', { token: tok(vetA), body: { providerId: 'p-bv-1', custom: true, weekly: [{ weekday: weekdayOf(d), slots: ['07:00'] }] } });
  assert.equal(put.status, 200);

  const newCust = async () => {
    const c = await app.registerCustomer();
    const pet = await app.createPet(c.token);
    return { ...c, pet, session: { token: c.token, user: c.user } };
  };
  const book = (c, serviceId, date, time, preferredVetId) => app.call('POST', '/bookings', {
    token: c.token, body: { petId: c.pet.id, serviceId, date, time, ...(preferredVetId ? { preferredVetId } : {}) }
  });

  // vet_busy: khách khác giữ chỗ vetB lúc 10:00 ngày d (qua app thật)
  const busyCust = await newCust();
  assert.equal((await book(busyCust, 's-bv-1', d, '10:00', vetB.id)).status, 201);

  const openBooking = (c, serviceId, extra = {}) => openPage(app, { html: 'booking.html', session: c.session, now: NOW, search: `?service=${serviceId}`, ...extra });
  const W = 'bookingWizardCard';
  const pick = (page, name, value) => page.fire(W, 'change', { name, value });
  const next = (page) => page.el('bookingNextBtn').fire('click');
  async function toStep3(page, c, serviceId, date) {
    pick(page, 'pet', c.pet.id);
    next(page);
    pick(page, 'service', serviceId);
    next(page);
    pick(page, 'date', date);
    await page.settle(350);
  }

  await t.test('(e) dịch vụ có bác sĩ: khối chọn bác sĩ, mặc định "Để cơ sở sắp xếp"; lưới giờ theo bác sĩ với nhãn chữ', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d);
    assert.equal(page.el('vetChoiceWrap').hidden, false);
    const choices = page.el('vetChoices').innerHTML;
    assert.ok(choices.includes('Để cơ sở sắp xếp'));
    assert.ok(/name="preferredVet" value="" checked/.test(choices));
    for (const n of ['BS Một', 'BS Hai', 'BS Ba']) assert.ok(choices.includes(n), n);
    assert.ok(!choices.includes('@') && !/\b09\d{8}\b/.test(choices), 'không lộ email/SĐT');
    assert.ok(page.getCalls('GET', '/vets?date=').length >= 1);

    // vet_off
    pick(page, 'preferredVet', vetA.id);
    assert.ok(page.el('timeSlots').innerHTML.includes('Bác sĩ không làm việc'));
    // vet_busy
    pick(page, 'preferredVet', vetB.id);
    assert.ok(page.el('timeSlots').innerHTML.includes('Bác sĩ đã có lịch'));
    // về cơ sở sắp xếp → GET /slots
    const before = page.getCalls('GET', '/slots').length;
    pick(page, 'preferredVet', '');
    await page.settle(300);
    assert.ok(page.getCalls('GET', '/slots').length > before);
    const html = page.el('timeSlots').innerHTML;
    assert.ok(!html.includes('Bác sĩ không làm việc') && !html.includes('Bác sĩ đã có lịch'));
  });

  await t.test('(e2) V2-FE: pill chỉ hiện dữ liệu có cấu trúc (không lộ bio) + nút "Xem hồ sơ"; API /vets trả đủ qualifications/facilities/completedCount', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d);
    const choices = page.el('vetChoices').innerHTML;
    assert.ok(!choices.includes('Tận tâm với nghề'), 'bio tự khai không còn ở pill chọn nhanh');
    assert.ok(/data-action="view-vet" data-vet-id="[^"]+"/.test(choices), 'mỗi bác sĩ có nút Xem hồ sơ');
    assert.equal((choices.match(/data-action="view-vet"/g) || []).length, 4, 'đủ 4 bác sĩ (A,B,C,X) đều có nút');

    const res = await app.call('GET', `/services/s-bv-1/vets?date=${d}`, { token: c.token });
    assert.equal(res.status, 200);
    const a = (res.data.vets || res.data).find((v) => v.vetId === vetA.id);
    assert.equal(a.qualifications, 'Thạc sĩ Thú y');
    assert.equal(a.bio, 'Tận tâm với nghề');
    assert.equal(a.completedCount, 0, 'chưa có ca hoàn tất nào ở thời điểm này');
    assert.ok(Array.isArray(a.facilities) && a.facilities.some((f) => f.providerId === 'p-bv-1' && f.name === 'Phòng khám Một'));
  });

  await t.test('(e) giờ đã chọn không còn khả dụng khi đổi bác sĩ → bị bỏ chọn và có thông báo', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d);
    pick(page, 'time', '08:30');
    pick(page, 'preferredVet', vetA.id); // vetA chỉ làm 07:00
    assert.ok(page.el('wizardMessage').textContent.includes('Khung giờ đã chọn không còn khả dụng'));
    next(page);
    assert.ok(page.el('wizardMessage').textContent.length > 0);
    assert.equal(page.getCalls('POST', '/bookings').length, 0);
  });

  await t.test('(e) dịch vụ không có bác sĩ / cơ sở mẫu: không có khối chọn, luồng cũ không thêm thông báo', async () => {
    for (const sid of ['s-bv-2', 's-bv-s']) {
      const c = await newCust();
      const page = await openBooking(c, sid);
      await toStep3(page, c, sid, d);
      assert.equal(page.el('vetChoiceWrap').hidden, true, sid);
      assert.equal(page.el('wizardMessage').textContent, '', sid);
      assert.equal(page.el('vetChoices').innerHTML, '');
    }
  });

  await t.test('(f) có chọn bác sĩ → body có preferredVetId; thẻ khách hiện "Bác sĩ đề nghị"', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d);
    pick(page, 'preferredVet', vetB.id);
    pick(page, 'time', '08:30');
    next(page);
    assert.equal(page.el('summaryVetRow').hidden, false);
    assert.equal(page.el('summaryVet').textContent, 'BS Hai');
    assert.equal(page.el('summaryVetHint').hidden, false);
    const bookingHtml = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../frontend/pages/booking.html'), 'utf8');
    assert.match(bookingHtml, /<p class="form-hint" id="summaryVetHint" hidden>Cơ sở sẽ xác nhận bác sĩ phụ trách khi duyệt lịch\.<\/p>/);
    next(page);
    await page.settle(400);
    const posts = page.getCalls('POST', '/bookings');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.preferredVetId, vetB.id);

    const dash = await openPage(app, { html: 'customer-dashboard.html', session: c.session, now: NOW });
    assert.ok(dash.el('bookingList').innerHTML.includes('Bác sĩ đề nghị: BS Hai'), dash.el('bookingList').innerHTML.slice(0, 400));
  });

  await t.test('(f) không chọn bác sĩ → body KHÔNG có preferredVetId; xác nhận ghi "Cơ sở sắp xếp"', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d);
    pick(page, 'time', '17:00');
    next(page);
    assert.equal(page.el('summaryVet').textContent, 'Cơ sở sắp xếp');
    assert.equal(page.el('summaryVetHint').hidden, true, 'không chọn bác sĩ → không hiện dòng phụ');
    next(page);
    await page.settle(400);
    const posts = page.getCalls('POST', '/bookings');
    assert.equal(posts.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(posts[0].body, 'preferredVetId'), false);
  });

  await t.test('(f) 409 vet_slot_taken: thông điệp server, tải lại vets + slots, bỏ chọn giờ, giữ bác sĩ', async () => {
    const c = await newCust();
    const rival = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d);
    pick(page, 'preferredVet', vetB.id);
    pick(page, 'time', '14:00');
    next(page);
    // đối thủ giành khung 14:00 của vetB trước
    assert.equal((await book(rival, 's-bv-1', d, '14:00', vetB.id)).status, 201);
    const vetsBefore = page.getCalls('GET', '/vets?date=').length;
    const slotsBefore = page.getCalls('GET', '/slots').length;
    next(page);
    await page.settle(500);
    const replay = await book(await newCust(), 's-bv-1', d, '14:00', vetB.id);
    assert.equal(replay.status, 409);
    assert.equal(page.el('wizardMessage').textContent, replay.message);
    assert.ok(page.getCalls('GET', '/vets?date=').length > vetsBefore, 'vets phải được tải lại');
    assert.ok(page.getCalls('GET', '/slots').length > slotsBefore, 'slots phải được tải lại');
    assert.ok(/name="preferredVet" value="[^"]+" checked/.test(page.el('vetChoices').innerHTML) === true, 'giữ bác sĩ đã chọn');
    assert.ok(page.el('timeSlots').innerHTML.includes('Bác sĩ đã có lịch'));
  });

  await t.test('(f) 409 vet_unavailable: bác sĩ vừa vắng → thông điệp server, giờ bị bỏ', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', d3);
    pick(page, 'preferredVet', vetB.id);
    pick(page, 'time', '08:30');
    next(page);
    const abs = await app.call('POST', '/vet/absences', { token: tok(vetB), body: { mode: 'closed', from: d3, to: d3 } });
    assert.equal(abs.status, 201);
    next(page);
    await page.settle(500);
    const msg = page.el('wizardMessage').textContent;
    assert.ok(msg.includes('Bác sĩ không làm việc'), msg);
    assert.ok(page.el('timeSlots').innerHTML.includes('Bác sĩ không làm việc'));
  });

  await t.test('(f) 422 preferredVetId → bỏ chọn bác sĩ + thông điệp', async () => {
    const ghost = uid(999);
    const fetchOverride = async (method, url) => {
      if (method === 'GET' && /\/services\/s-bv-1\/vets\?/.test(url)) {
        const real = await (await globalThis.fetch(url)).json();
        real.data.vets.push({ vetId: ghost, fullName: 'BS Ma', slots: real.data.vets[0].slots.map((s) => ({ time: s.time, available: true, reason: null })) });
        return new Response(JSON.stringify(real), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return null;
    };
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1', { fetchOverride });
    await toStep3(page, c, 's-bv-1', dP);
    pick(page, 'preferredVet', ghost);
    pick(page, 'time', '17:00');
    next(page);
    next(page);
    await page.settle(500);
    assert.ok(page.el('wizardMessage').textContent.length > 0);
    assert.ok(/name="preferredVet" value="" checked/.test(page.el('vetChoices').innerHTML));
  });

  // ---------- (g) provider ----------
  const provSession = { token: tok(prov1), user: { id: prov1.id, role: 'provider', fullName: prov1.fullName, email: prov1.email } };
  const openProv = () => openPage(app, { html: 'provider-bookings.html', session: provSession, now: NOW, search: `?from=${today}&to=${addDays(today, 10)}` });

  const cX1 = await newCust(); const cX3 = await newCust(); const cX4 = await newCust(); const cX5 = await newCust(); const cXss = await newCust();
  const x1 = await book(cX1, 's-bv-1', dP, '08:30', vetC.id);
  const x3 = await book(cX3, 's-bv-1', dP, '08:30');
  const x4 = await book(cX4, 's-bv-1', dP, '10:00');
  const x5 = await book(cX5, 's-bv-1', dQ, '08:30', vetC.id);
  const xs = await book(cXss, 's-bv-1', dX, '08:30', vetX.id);
  for (const r of [x1, x3, x4, x5, xs]) assert.equal(r.status, 201, JSON.stringify(r.body));
  const idOf = (r) => r.data.id || r.data.booking?.id;

  await t.test('(g) thẻ hiện "Khách chọn bác sĩ" + "Cần gán bác sĩ"; hộp Gán chọn sẵn bác sĩ ưu tiên', async () => {
    const page = await openProv();
    const html = page.el('providerBookingList').innerHTML;
    assert.ok(html.includes('Khách chọn bác sĩ:') && html.includes('BS Ba'));
    assert.ok(html.includes('Cần gán bác sĩ'));
    page.click('providerBookingList', 'assign-vet', { id: idOf(x1) });
    await page.settle(300);
    const modal = page.modals()[0];
    assert.ok(modal, 'hộp Gán phải mở');
    assert.ok(modal._html.includes(`value="${vetC.id}" selected`));
    modal.querySelector('[data-modal-cancel]').fire('click');
  });

  await t.test('(g) 409 vet_slot_taken / vet_unavailable: thông điệp trong hộp, nạp lại danh sách, hộp không đóng (SLOT-C 3b)', async () => {
    // Danh sách "cũ" (canAssign=true) ở lần nạp đầu để mô phỏng bác sĩ vừa kín/vắng giữa lúc mở hộp và bấm Lưu.
    const staleFirst = (vet) => {
      let served = false;
      return async (method, url) => {
        if (method === 'GET' && /\/assignable-vets/.test(url) && !served) {
          served = true;
          return new Response(JSON.stringify({ success: true, data: [{ vetId: vet.id, fullName: vet.fullName, remainingMinutes: 90, canAssign: true }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return null;
      };
    };
    const openProvStale = (vet) => openPage(app, { html: 'provider-bookings.html', session: provSession, now: NOW, search: `?from=${today}&to=${addDays(today, 10)}`, fetchOverride: staleFirst(vet) });

    // vetC đang giữ 08:30 ngày dP (lịch x1, 90 phút) → gán x3 cho vetC: vet_slot_taken
    let page = await openProvStale(vetC);
    page.click('providerBookingList', 'assign-vet', { id: idOf(x3) });
    await page.settle(300);
    let modal = page.modals()[0];
    modal.querySelector('#assignVetSelect').value = vetC.id;
    const loadsBefore = page.getCalls('GET', '/assignable-vets').length;
    modal.querySelector('[data-modal-confirm]').fire('click');
    await page.settle(500);
    assert.ok(modal._html.includes('Bác sĩ vừa kín khung giờ, vui lòng chọn lại'), modal._html);
    assert.ok(page.getCalls('GET', '/assignable-vets').length > loadsBefore, 'phải nạp lại danh sách');
    assert.equal(modal.removed, false, 'hộp không được đóng');
    assert.ok(/<option value="[^"]+" disabled>[^<]*Không đủ thời gian/.test(modal._html), 'danh sách mới: bác sĩ kín bị disabled kèm chữ');
    modal.querySelector('[data-modal-cancel]').fire('click');

    // vetC vắng cả ngày dP → x4 gán vetC: vet_unavailable (thông điệp của máy chủ + nạp lại)
    assert.equal((await app.call('POST', '/vet/absences', { token: tok(vetC), body: { mode: 'closed', from: dP, to: dP } })).status, 201);
    page = await openProvStale(vetC);
    page.click('providerBookingList', 'assign-vet', { id: idOf(x4) });
    await page.settle(300);
    modal = page.modals()[0];
    modal.querySelector('#assignVetSelect').value = vetC.id;
    modal.querySelector('[data-modal-confirm]').fire('click');
    await page.settle(500);
    const replay2 = await app.call('PATCH', `/bookings/${idOf(x4)}/vet`, { token: provSession.token, body: { vetId: vetC.id } });
    assert.equal(replay2.status, 409);
    assert.ok(modal._html.includes(replay2.message.replace(/&/g, '&amp;')), 'thông điệp phải là của máy chủ');
    assert.equal(modal.removed, false);
    modal.querySelector('[data-modal-cancel]').fire('click');
  });

  await t.test('(g) confirm tự gán → Toast có tên bác sĩ; bác sĩ ưu tiên đã vắng → vẫn xác nhận, thẻ "Cần gán bác sĩ"', async () => {
    const page = await openProv();
    page.click('providerBookingList', 'confirm', { id: idOf(x5) });
    await page.settle(400);
    assert.ok(page.toastTitles().some((s) => s.includes('Đã xác nhận và gán bác sĩ BS Ba')), page.toastTitles().join('|'));

    page.click('providerBookingList', 'confirm', { id: idOf(x1) }); // vetC đã vắng ngày dP
    await page.settle(400);
    assert.ok(page.toastTitles().includes('Đã xác nhận'));
    const html = page.el('providerBookingList').innerHTML;
    assert.ok(html.includes('Cần gán bác sĩ'), 'lịch đã xác nhận nhưng chưa có bác sĩ');
  });

  await t.test('(h) XSS: tên bác sĩ hiển thị thành chữ ở booking-flow, thẻ khách, provider', async () => {
    const c = await newCust();
    const page = await openBooking(c, 's-bv-1');
    await toStep3(page, c, 's-bv-1', dX);
    const choices = page.el('vetChoices').innerHTML;
    assert.ok(!choices.includes('<img src=x'), 'booking-flow');
    assert.ok(choices.includes('&lt;img'));

    const dash = await openPage(app, { html: 'customer-dashboard.html', session: cXss.session, now: NOW });
    const list = dash.el('bookingList').innerHTML;
    assert.ok(list.includes('Bác sĩ đề nghị:') && !list.includes('<img src=x') && list.includes('&lt;img'), 'thẻ khách');

    const prov = await openProv();
    const ph = prov.el('providerBookingList').innerHTML;
    assert.ok(ph.includes('Khách chọn bác sĩ:') && !ph.includes('<img src=x') && ph.includes('&lt;img'), 'provider');
  });
});
