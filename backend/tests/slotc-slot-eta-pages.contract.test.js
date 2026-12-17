'use strict';

/**
 * SLOT-C — Contract giao diện: thời lượng dịch vụ, "Còn ~N phút", giờ dự kiến (ước tính), hộp "Gán bác sĩ".
 * Script thật + app thật + DB giả (QUY TẮC 11, 13e): không giả Dialog/Fmt/Panel. Chỉ `fetchOverride` ở mức mạng khi cần
 * dữ liệu "cũ"/thiếu trường mà máy chủ thật không tự sinh ra.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage } = require('./helpers/page-dom');
const { todayInTz, addDays } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z');
const uid = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;
const XSS_NAME = '<img src=x onerror=alert(1)>';
const FRONTEND = path.resolve(__dirname, '../../frontend');

const json = (data, status = 200) => new Response(JSON.stringify({ success: true, data }), { status, headers: { 'Content-Type': 'application/json' } });
/** Lấy phản hồi thật rồi cho sửa `data` (để mô phỏng máy chủ cũ / dữ liệu thiếu trường). */
async function realThen(url, init, mutate) {
  const body = await (await globalThis.fetch(url, init)).json();
  mutate(body.data);
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}
const listOf = (data) => (Array.isArray(data) ? data : (data.items || data.bookings || []));

test('SLOT-C giao diện: thời lượng, còn ~N phút, giờ dự kiến, gán bác sĩ theo số phút', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  const d1 = addDays(today, 2);
  const d2 = addDays(today, 7);
  const d3 = addDays(today, 9);
  const tok = (u) => makeToken(u, app.config);

  state.providers.push(
    { id: 'fc-1', name: 'Cơ sở Một', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false },
    { id: 'fc-2', name: 'Cơ sở Hai', area: 'Quận 2', type: 'clinic', isActive: true, isSample: false }
  );
  const mkSvc = (id, providerId, category, extra = {}) => ({
    id, providerId, category, categoryLabel: category === 'hotel' ? 'Lưu trú' : 'Khám & điều trị', name: `Dịch vụ ${id}`, priceVnd: 100000, unit: 'lượt',
    slotCapacity: 1, durationMinutes: 45, isSample: false, active: true, isActive: true, ...extra
  });
  state.services.push(
    mkSvc('sv-med', 'fc-1', 'medical'),
    mkSvc('sv-hotel', 'fc-1', 'hotel', { slotCapacity: 2, durationMinutes: 30 }),
    mkSvc('sv-xss', 'fc-1', 'medical', { name: XSS_NAME, durationMinutes: 30, slotCapacity: 2 }),
    mkSvc('sv-vet', 'fc-2', 'medical', { slotCapacity: 3 })
  );
  const mkUser = (n, role, extra = {}) => ({
    id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `sc${n}@slotc.test`, phone: `09500000${String(n).padStart(2, '0')}`, providerId: null, ...extra
  });
  const prov1 = mkUser(1, 'provider', { providerId: 'fc-1', fullName: 'Chủ Một' });
  const prov2 = mkUser(2, 'provider', { providerId: 'fc-2', fullName: 'Chủ Hai' });
  const vetA = mkUser(3, 'vet', { providerId: 'fc-2', fullName: 'BS Anh' });
  const vetB = mkUser(4, 'vet', { providerId: 'fc-2', fullName: 'BS Bình' });
  state.users.push(prov1, prov2, vetA, vetB);
  for (const v of [vetA, vetB]) {
    state.vetFacilities.push({ vetId: v.id, providerId: 'fc-2', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  }
  const sess = (u) => ({ token: tok(u), user: { id: u.id, role: u.role, fullName: u.fullName, email: u.email } });

  const newCust = async () => {
    const c = await app.registerCustomer();
    const pet = await app.createPet(c.token);
    return { ...c, pet, session: { token: c.token, user: c.user } };
  };
  const book = (c, serviceId, date, time, preferredVetId) => app.call('POST', '/bookings', {
    token: c.token, body: { petId: c.pet.id, serviceId, date, time, ...(preferredVetId ? { preferredVetId } : {}) }
  });
  const idOf = (r) => r.data.id || r.data.booking?.id;

  // ---------- dữ liệu nền cơ sở 1 (khám 45 phút, 1 quầy = quỹ 90 phút/khung) ----------
  const cA = await newCust(); const cB = await newCust(); const cC = await newCust();
  const rA = await book(cA, 'sv-med', d1, '07:00');
  const rB = await book(cB, 'sv-med', d1, '07:00');
  const rC = await book(cC, 'sv-med', d1, '08:30');
  for (const r of [rA, rB, rC]) assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await book(await newCust(), 'sv-med', d1, '07:00')).status, 409, 'khách thứ ba vào khung kín bị từ chối');

  // ---------- (a) form dịch vụ ----------
  await t.test('(a) form dịch vụ: 4/95/33 bị chặn ngay, hotel không có ô thời lượng, 30 gửi đúng durationMinutes', async () => {
    const page = await openPage(app, { html: 'provider-services.html', session: sess(prov1), now: NOW });
    const openDlg = () => {
      page.el('openAddServiceBtn').fire('click');
      const dlg = page.bodyKids().filter((k) => k._html.includes('id="svcDuration"')).pop();
      assert.ok(dlg, 'hộp thêm dịch vụ phải mở');
      return dlg;
    };
    const fill = (dlg, over = {}) => {
      const v = { svcName: 'Tắm spa thử', svcPrice: '120000', svcUnit: 'lượt', svcCapacity: '2', svcCategoryLabel: 'Khám & điều trị', ...over };
      for (const [id, val] of Object.entries(v)) dlg.querySelector(`#${id}`).value = val;
    };
    const dlg = openDlg();
    assert.ok(dlg._html.includes('Số quầy/bàn phục vụ song song'));
    assert.ok(dlg._html.includes('Mỗi quầy phục vụ tối đa 90 phút mỗi khung giờ'));
    assert.ok(dlg._html.includes('Tắm/spa 30, khám bệnh 45'));
    assert.ok(/id="svcDuration"[^>]*min="5"[^>]*max="90"[^>]*step="5"[^>]*value="30"/.test(dlg._html), 'mặc định 30, 5–90, bước 5');

    fill(dlg);
    for (const bad of ['4', '95', '33']) {
      dlg.querySelector('#svcDuration').value = bad;
      dlg.querySelector('#serviceModalForm').fire('submit');
      await page.settle(150);
      assert.equal(page.getCalls('POST', '/provider/services').length, 0, `${bad} không được gọi API`);
      const err = dlg.querySelector('#svcDuration-error');
      assert.equal(err.hidden, false, bad);
      assert.ok(err.textContent.includes('từ 5 đến 90') && err.textContent.includes('bội của 5'), err.textContent);
    }
    dlg.querySelector('#svcDuration').value = '30';
    dlg.querySelector('#serviceModalForm').fire('submit');
    await page.settle(500);
    const posts = page.getCalls('POST', '/provider/services');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.durationMinutes, 30);
    assert.equal(posts[0].body.category, 'medical');
    assert.equal(state.services.find((s) => s.name === 'Tắm spa thử').durationMinutes, 30, 'máy chủ lưu đúng thời lượng');

    // hotel: ẩn ô thời lượng, nhãn đổi thành số chỗ lưu trú, không gửi durationMinutes
    const dlg2 = openDlg();
    fill(dlg2, { svcName: 'Phòng lưu trú thử', svcCategoryLabel: 'Lưu trú' });
    dlg2.querySelector('#svcCategory').value = 'hotel';
    dlg2.querySelector('#svcCategory').fire('change');
    assert.equal(dlg2.querySelector('#svcDurationGroup').hidden, true, 'hotel ẩn ô thời lượng');
    assert.equal(dlg2.querySelector('#svcCapacityLabelText').textContent, 'Số chỗ lưu trú mỗi khung giờ');
    dlg2.querySelector('#svcDuration').value = '4'; // giá trị rác trong ô ẩn không được chặn
    dlg2.querySelector('#serviceModalForm').fire('submit');
    await page.settle(500);
    const posts2 = page.getCalls('POST', '/provider/services');
    assert.equal(posts2.length, 2);
    assert.equal(posts2[1].body.category, 'hotel');
    assert.ok(!('durationMinutes' in posts2[1].body), 'hotel không gửi durationMinutes');

    // danh sách: khám/spa hiện thời lượng + số quầy; lưu trú hiện số chỗ lưu trú
    const html = page.el('serviceListContainer').innerHTML;
    assert.ok(html.includes('Thời lượng:') && html.includes('30 phút') && html.includes('Số quầy/bàn:'), 'dòng khám/spa');
    assert.ok(html.includes('Số chỗ lưu trú:'), 'dòng lưu trú');
  });

  // ---------- (b) bước chọn khung giờ ----------
  const W = 'bookingWizardCard';
  const pick = (page, name, value) => page.fire(W, 'change', { name, value });
  const next = (page) => page.el('bookingNextBtn').fire('click');
  async function toStep3(page, c, serviceId, date) {
    pick(page, 'pet', c.pet.id); next(page);
    pick(page, 'service', serviceId); next(page);
    pick(page, 'date', date);
    await page.settle(400);
  }
  const openBooking = (c, serviceId, extra = {}) => openPage(app, { html: 'booking.html', session: c.session, now: NOW, search: `?service=${serviceId}`, ...extra });

  await t.test('(b) 6 khung: khung không đủ phút bị vô hiệu hóa "Hết chỗ"; không hiện số phút/số quầy nội bộ cho khách', async () => {
    const c = await newCust();
    const page = await openBooking(c, 'sv-med');
    await toStep3(page, c, 'sv-med', d1);
    const html = page.el('timeSlots').innerHTML;
    assert.equal((html.match(/name="time"/g) || []).length, 6, '6 khung giờ');
    assert.ok(html.includes('Sáng') && html.includes('Chiều'), 'nhóm Sáng/Chiều');
    assert.ok(/name="time" value="07:00"[^>]*disabled/.test(html), '07:00 kín (2×45) bị vô hiệu hóa');
    const chip = (time) => html.split(`value="${time}"`)[1].split('</label>')[0];
    assert.ok(chip('07:00').includes('Hết chỗ') && !chip('07:00').includes('Còn ~'));
    // Còn chỗ: không bị vô hiệu hóa, nhưng không hiện số phút còn lại (ngân sách nội bộ, dễ hiểu lầm — vd "Còn ~900 phút").
    assert.ok(!/value="08:30"[^>]*disabled/.test(html) && !chip('08:30').includes('Còn ~'));
    assert.ok(!chip('10:00').includes('Còn ~'));
    assert.ok(!/quầy/i.test(page.el('serviceChoices').innerHTML + html), 'không hiện số quầy cho khách');
    assert.ok(!html.includes('Còn ~'), 'không còn khung nào hiện số phút nội bộ');

    // máy chủ nói còn chỗ nhưng số phút còn lại < thời lượng dịch vụ (45): khách vẫn vô hiệu hóa đúng (logic server-side không đổi)
    const over = await openBooking(c, 'sv-med', {
      fetchOverride: async (method, url, init) => (method === 'GET' && /\/services\/sv-med\/slots/.test(url)
        ? realThen(url, init, (data) => { const s = (data.slots || data).find((x) => x.time === '10:00'); s.available = true; s.remainingMinutes = 30; })
        : null)
    });
    await toStep3(over, c, 'sv-med', d1);
    const h2 = over.el('timeSlots').innerHTML;
    assert.ok(/name="time" value="10:00"[^>]*disabled/.test(h2));
    assert.ok(h2.split('value="10:00"')[1].split('</label>')[0].includes('Hết chỗ'));
    assert.ok(!h2.includes('Còn ~'));
  });

  await t.test('(b) bước 4 có "Thời lượng"; lưu trú không có; sau đặt hiện giờ dự kiến (ước tính)', async () => {
    const c = await newCust();
    const page = await openBooking(c, 'sv-med');
    await toStep3(page, c, 'sv-med', d1);
    pick(page, 'time', '08:30');
    next(page);
    assert.equal(page.el('summaryDurationRow').hidden, false);
    assert.equal(page.el('summaryDuration').textContent, '45 phút');
    next(page); // gửi đặt lịch
    await page.settle(600);
    const done = page.el(W).innerHTML;
    assert.ok(done.includes('Thời lượng:') && done.includes('45 phút'), done);
    assert.ok(done.includes('Dự kiến có mặt khoảng') && done.includes('09:15') && done.includes('(ước tính)'), done);
    assert.ok(done.includes('khung <strong>08:30</strong>'), 'giờ hẹn chính thức vẫn là mốc khung');

    const hc = await newCust();
    const hp = await openBooking(hc, 'sv-hotel');
    await toStep3(hp, hc, 'sv-hotel', d1);
    pick(hp, 'time', '07:00');
    next(hp);
    assert.equal(hp.el('summaryDurationRow').hidden, true, 'lưu trú không hiện thời lượng');
  });

  // ---------- (c) thẻ lịch khách ----------
  await t.test('(c) thẻ lịch: có etaTime → "dự kiến" + "(ước tính)"; trùng khung → "Đến đúng giờ khung"; thiếu etaTime → không hiện', async () => {
    const second = await openPage(app, { html: 'customer-dashboard.html', session: cB.session, now: NOW });
    const h2 = second.el('bookingList').innerHTML;
    assert.ok(h2.includes('Khung 07:00 · dự kiến có mặt ~07:45 (ước tính)'), h2);
    const first = await openPage(app, { html: 'customer-dashboard.html', session: cA.session, now: NOW });
    const h1 = first.el('bookingList').innerHTML;
    assert.ok(h1.includes('Đến đúng giờ khung') && !h1.includes('dự kiến'), h1);
    const none = await openPage(app, {
      html: 'customer-dashboard.html', session: cB.session, now: NOW,
      fetchOverride: async (method, url, init) => (method === 'GET' && /\/bookings(\?|$)/.test(url)
        ? realThen(url, init, (data) => listOf(data).forEach((b) => { delete b.etaTime; delete b.queueOrder; }))
        : null)
    });
    const hn = none.el('bookingList').innerHTML;
    assert.ok(hn.includes('Dịch vụ sv-med') && !hn.includes('dự kiến') && !hn.includes('ước tính') && !hn.includes('Đến đúng giờ khung'), hn);
  });

  // ---------- (d) cơ sở / bác sĩ: thứ tự + ETA ----------
  await t.test('(d) cơ sở: "Khung · thứ tự · dự kiến" và sắp theo queueOrder trong cùng khung', async () => {
    const reverse = async (method, url, init) => (method === 'GET' && /\/provider\/bookings/.test(url)
      ? realThen(url, init, (data) => { const l = Array.isArray(data) ? data : (data.bookings || data.items); l.reverse(); })
      : null);
    const page = await openPage(app, { html: 'provider-bookings.html', session: sess(prov1), now: NOW, search: `?from=${today}&to=${addDays(today, 12)}`, fetchOverride: reverse });
    const html = page.el('providerBookingList').innerHTML;
    assert.ok(html.includes('Khung 07:00 · thứ tự #2 · dự kiến ~07:45 (ước tính)'), html);
    assert.ok(html.includes('Khung 07:00 · thứ tự #1 · dự kiến ~07:00 (ước tính)'), html);
    assert.ok(html.indexOf('thứ tự #1') < html.indexOf('thứ tự #2'), 'máy chủ trả ngược → trang vẫn xếp #1 trước #2');
  });

  // ---------- cơ sở 2: bác sĩ ----------
  const vc1 = await newCust(); const vc2 = await newCust(); const vc3 = await newCust();
  const v1 = await book(vc1, 'sv-vet', d1, '08:30', vetA.id);
  const v2 = await book(vc2, 'sv-vet', d1, '08:30', vetA.id);
  const v3 = await book(vc3, 'sv-vet', d1, '08:30'); // chưa gán
  for (const r of [v1, v2, v3]) assert.equal(r.status, 201, JSON.stringify(r.body));
  const vetSession = sess(vetA);
  const provSession2 = sess(prov2);
  const confirmAll = async () => { for (const r of [v1, v2, v3]) await app.call('PATCH', `/bookings/${idOf(r)}/confirm`, { token: provSession2.token }); };
  await confirmAll();

  await t.test('(d) bác sĩ: danh sách hiện thứ tự + ETA, sắp theo queueOrder; dashboard chỉ hiện khi API trả', async () => {
    const reverse = async (method, url, init) => (method === 'GET' && /\/vet\/bookings/.test(url)
      ? realThen(url, init, (data) => { const l = Array.isArray(data) ? data : (data.items || data.bookings); l.reverse(); })
      : null);
    const page = await openPage(app, { html: 'vet-bookings.html', session: vetSession, now: NOW, search: '?view=all', fetchOverride: reverse });
    const html = page.el('vetBookingsList').innerHTML;
    assert.ok(html.includes('Khung 08:30 · thứ tự #1 · dự kiến ~08:30 (ước tính)'), html);
    assert.ok(html.includes('Khung 08:30 · thứ tự #2 · dự kiến ~09:15 (ước tính)'), html);
    assert.ok(html.indexOf('thứ tự #1') < html.indexOf('thứ tự #2'));

    // /vet/overview thật chưa trả etaTime/queueOrder → không suy diễn; khi API trả thì hiện
    const plain = await openPage(app, { html: 'vet-dashboard.html', session: vetSession, now: NOW });
    const ph = plain.el('vetOverviewContainer').innerHTML;
    assert.ok(!ph.includes('dự kiến') && !ph.includes('thứ tự #'), 'không tự suy diễn khi API không trả');
    const withEta = await openPage(app, {
      html: 'vet-dashboard.html', session: vetSession, now: NOW,
      fetchOverride: async (method, url, init) => (method === 'GET' && /\/vet\/overview/.test(url)
        ? realThen(url, init, (data) => (data.upcoming || []).forEach((b, i) => { b.queueOrder = i + 1; b.etaTime = i ? '09:15' : b.time; }))
        : null)
    });
    const wh = withEta.el('vetOverviewContainer').innerHTML;
    if ((state.bookings.filter((b) => b.vetId === vetA.id && b.status === 'confirmed').length) > 0) {
      assert.ok(wh.includes('thứ tự #1') && wh.includes('(ước tính)'), wh.slice(0, 400));
    }
  });

  // ---------- (f) hộp "Gán bác sĩ" ----------
  const openProv2 = (extra = {}) => openPage(app, { html: 'provider-bookings.html', session: provSession2, now: NOW, search: `?from=${today}&to=${addDays(today, 12)}`, ...extra });

  await t.test('(f) bác sĩ không đủ phút bị disabled kèm chữ "Không đủ thời gian"; bác sĩ đủ phút chọn sẵn', async () => {
    const page = await openProv2();
    page.click('providerBookingList', 'assign-vet', { id: idOf(v3) });
    await page.settle(400);
    const modal = page.modals()[0];
    assert.ok(modal, 'hộp Gán mở');
    assert.ok(page.getCalls('GET', `/bookings/${idOf(v3)}/assignable-vets`).length >= 1, 'nguồn danh sách là assignable-vets');
    const h = modal._html;
    assert.ok(new RegExp(`<option value="${vetA.id}" disabled>BS Anh — còn 0 phút · Không đủ thời gian</option>`).test(h), h);
    assert.ok(new RegExp(`<option value="${vetB.id}" selected>BS Bình — còn \\d+ phút</option>`).test(h), h);
    assert.ok(!/data-modal-confirm disabled/.test(h), 'còn người đủ phút → nút Lưu mở');
    modal.querySelector('[data-modal-cancel]').fire('click');
  });

  await t.test('(f) không ai đủ thời gian → thông báo + khóa nút Lưu', async () => {
    const cX = await newCust(); const cY = await newCust(); const cZ = await newCust();
    const x1 = await book(cX, 'sv-vet', d2, '08:30', vetA.id);
    const x2 = await book(cY, 'sv-vet', d2, '08:30', vetA.id);
    const x3 = await book(cZ, 'sv-vet', d2, '08:30'); // chưa gán, lúc đặt vetB còn trống
    for (const r of [x1, x2, x3]) assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await app.call('POST', '/vet/absences', { token: tok(vetB), body: { mode: 'closed', from: d2, to: d2 } })).status, 201);
    const page = await openProv2();
    page.click('providerBookingList', 'assign-vet', { id: idOf(x3) });
    await page.settle(400);
    const modal = page.modals()[0];
    assert.ok(modal);
    assert.ok(modal._html.includes('Khung giờ này chưa có bác sĩ đủ thời gian trống'), modal._html);
    assert.ok(/data-modal-confirm disabled/.test(modal._html), 'nút Lưu bị khóa');
    modal.querySelector('[data-modal-cancel]').fire('click');
  });

  await t.test('(f) 409 vet_slot_taken khi Lưu → "Bác sĩ vừa kín khung giờ, vui lòng chọn lại" + nạp lại danh sách, hộp không đóng', async () => {
    let served = false;
    const stale = async (method, url, init) => {
      if (method === 'GET' && /\/assignable-vets/.test(url) && !served) {
        served = true;
        return json([{ vetId: vetA.id, fullName: 'BS Anh', remainingMinutes: 90, canAssign: true }]);
      }
      return null;
    };
    const page = await openProv2({ fetchOverride: stale });
    page.click('providerBookingList', 'assign-vet', { id: idOf(v3) });
    await page.settle(400);
    const modal = page.modals()[0];
    modal.querySelector('#assignVetSelect').value = vetA.id;
    const before = page.getCalls('GET', '/assignable-vets').length;
    modal.querySelector('[data-modal-confirm]').fire('click');
    await page.settle(600);
    assert.ok(modal._html.includes('Bác sĩ vừa kín khung giờ, vui lòng chọn lại'), modal._html);
    assert.ok(page.getCalls('GET', '/assignable-vets').length > before, 'nạp lại danh sách');
    assert.equal(modal.removed, false);
    assert.ok(new RegExp(`<option value="${vetA.id}" disabled>`).test(modal._html), 'danh sách mới: bác sĩ kín bị khóa');
    modal.querySelector('[data-modal-cancel]').fire('click');
  });

  // ---------- (g) XSS qua Fmt.esc ----------
  await t.test('(g) tên dịch vụ chứa <img onerror> hiển thị dạng chữ ở form đặt, thẻ khách, danh sách cơ sở và danh sách dịch vụ', async () => {
    const cx = await newCust();
    const rx = await book(cx, 'sv-xss', d3, '07:00');
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    const safe = (h) => assert.ok(h.includes('&lt;img') && !h.includes('<img src=x'), h.slice(0, 300));

    const bp = await openBooking(cx, 'sv-xss');
    pick(bp, 'pet', cx.pet.id); next(bp);
    safe(bp.el('serviceChoices').innerHTML);
    await bp.settle(100);

    const dash = await openPage(app, { html: 'customer-dashboard.html', session: cx.session, now: NOW });
    safe(dash.el('bookingList').innerHTML);

    const pb = await openPage(app, { html: 'provider-bookings.html', session: sess(prov1), now: NOW, search: `?from=${today}&to=${addDays(today, 12)}` });
    safe(pb.el('providerBookingList').innerHTML);

    const ps = await openPage(app, { html: 'provider-services.html', session: sess(prov1), now: NOW });
    safe(ps.el('serviceListContainer').innerHTML);
  });

  // ---------- (e) quy tắc kỹ thuật ----------
  await t.test('(e) file đã sửa không có style="" và không dùng res.data / .data?.', () => {
    const files = [
      'js/pages/booking-flow.js', 'js/pages/dashboard-customer.js', 'js/pages/booking-transfer-panel.js', 'js/pages/provider-services.js',
      'js/pages/provider-bookings.js', 'js/pages/vet-bookings.js', 'js/pages/dashboard-vet.js',
      'pages/booking.html', 'pages/provider-services.html'
    ];
    for (const f of files) {
      const src = fs.readFileSync(path.join(FRONTEND, f), 'utf8');
      assert.ok(!/\sstyle\s*=\s*["'`]/.test(src), `${f}: không được có style=""`);
      assert.ok(!/res\.data|\.data\?\./.test(src), `${f}: Api.* đã trả thẳng payload.data`);
      assert.ok(!/\balert\(/.test(src), `${f}: không dùng alert`);
    }
  });
});
