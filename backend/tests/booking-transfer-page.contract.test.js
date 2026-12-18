'use strict';

/**
 * B3c-FE — Contract: khách chuyển lịch sang chi nhánh khác (customer-dashboard.html) và
 * dấu "chuyển đến" cho provider (provider-bookings.html).
 * Script THẬT + app thật + DB giả (QUY TẮC 11, 13e): không giả Dialog/Panel/Fmt/Toast/Api.
 * DB giả không bắt lỗi kiểu/ràng buộc → smoke-booking-transfer.js (SQL thật) do chủ dự án chạy.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { openPage, FRONTEND } = require('./helpers/page-dom');
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z'); // 10:00 giờ VN
const uid = (n) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
const XSS = '<img src=x onerror=alert(1)>';
const MINUS = '−';

const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8');

test('B3c-FE (a) tĩnh: thứ tự script, tệp tồn tại, CSS xfer-*, không res.data/style=/console./inline handler', () => {
  const html = read('pages/customer-dashboard.html');
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  const idx = (part) => srcs.findIndex((s) => s.endsWith(part));
  for (const s of srcs) {
    assert.ok(fs.existsSync(path.resolve(FRONTEND, 'pages', s)), `thiếu script ${s}`);
  }
  for (const part of ['services/booking-transfer.service.js', 'pages/booking-transfer-panel.js', 'pages/dashboard-customer.js']) {
    assert.ok(idx(part) >= 0, `customer-dashboard.html thiếu ${part}`);
  }
  for (const dep of ['utils/format.js', 'components/toast.js', 'components/panel.js', 'components/dialog.js', 'config/api.config.js', 'services/catalog.service.js']) {
    assert.ok(idx(dep) >= 0 && idx(dep) < idx('services/booking-transfer.service.js'), `${dep} phải tải trước booking-transfer.service.js`);
    assert.ok(idx(dep) < idx('pages/booking-transfer-panel.js'), `${dep} phải tải trước booking-transfer-panel.js`);
  }
  assert.ok(idx('services/booking-transfer.service.js') < idx('pages/booking-transfer-panel.js'), 'service trước panel');
  assert.ok(idx('pages/booking-transfer-panel.js') < idx('pages/dashboard-customer.js'), 'panel phải tải TRƯỚC dashboard-customer.js');

  const css = fs.readdirSync(path.join(FRONTEND, 'css')).filter((f) => f.endsWith('.css')).map((f) => read(`css/${f}`)).join('\n');
  const panelSrc = read('js/pages/booking-transfer-panel.js');
  const used = new Set();
  for (const m of panelSrc.matchAll(/class="([^"]+)"/g)) {
    for (const tok of m[1].replace(/\$\{[^}]+\}/g, ' ').split(/\s+/)) if (tok.startsWith('xfer-')) used.add(tok);
  }
  assert.ok(used.size >= 10, 'phải tìm thấy các lớp xfer-* trong panel');
  for (const cls of used) assert.ok(new RegExp(`\\.${cls}(?![a-zA-Z0-9_-])`).test(css), `lớp .${cls} chưa có trong CSS`);

  for (const rel of ['js/services/booking-transfer.service.js', 'js/pages/booking-transfer-panel.js', 'js/pages/dashboard-customer.js', 'js/pages/provider-bookings.js']) {
    const src = read(rel);
    assert.ok(!/res\.data\b/.test(src), `${rel}: không được dùng res.data`);
    assert.ok(!/style="/i.test(src), `${rel}: không được chèn style=""`);
    assert.ok(!/console\./.test(src), `${rel}: không được có console.*`);
    assert.ok(!/\son(click|change|input|submit)=/i.test(src), `${rel}: không inline handler`);
  }
});

test('B3c-FE booking transfer pages contract (b–h)', async (t) => {
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  const d = (n) => addDays(today, n);

  // ---------- dữ liệu: chuỗi cha–con, cơ sở khác chuỗi, dịch vụ khác Category ----------
  const mkProv = (id, name, extra = {}) => ({ id, name, area: `Quận ${id}`, type: 'clinic', isActive: true, isSample: false, ...extra });
  state.providers.push(
    mkProv('x-root', 'Chuỗi Gốc'),
    mkProv('x-b1', 'Chi nhánh Một', { parentProviderId: 'x-root' }),
    mkProv('x-b2', 'Chi nhánh Hai', { parentProviderId: 'x-root' }),
    mkProv('x-bx', XSS, { parentProviderId: 'x-root' }),
    mkProv('x-off', 'Chi nhánh Ngừng', { parentProviderId: 'x-root', isActive: false }),
    mkProv('x-sample', 'Chi nhánh Mẫu', { parentProviderId: 'x-root', isSample: true }),
    mkProv('x-other', 'Chuỗi Khác'),
    mkProv('x-solo', 'Cơ sở Độc Lập')
  );
  const mkSvc = (id, providerId, extra = {}) => ({
    id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name: `Khám ${id}`,
    priceVnd: 100000, unit: 'lượt', slotCapacity: 2, durationMinutes: 90, isSample: false, active: true, ...extra
  });
  state.services.push(
    mkSvc('x-sv-root', 'x-root', { priceVnd: 100000 }),
    mkSvc('x-sv-b1', 'x-b1', { priceVnd: 150000 }),
    mkSvc('x-sv-b1-cheap', 'x-b1', { priceVnd: 80000 }),
    mkSvc('x-sv-b1-same', 'x-b1', { priceVnd: 100000 }),
    mkSvc('x-sv-b2', 'x-b2', { priceVnd: 120000, slotCapacity: 1 }),
    mkSvc('x-sv-b2-spa', 'x-b2', { category: 'grooming', categoryLabel: 'Làm đẹp' }),
    mkSvc('x-sv-bx', 'x-bx', { name: XSS, priceVnd: 100000 }),
    mkSvc('x-sv-off', 'x-off'),
    mkSvc('x-sv-sample', 'x-sample', { isSample: true }),
    mkSvc('x-sv-other', 'x-other'),
    mkSvc('x-sv-solo', 'x-solo')
  );
  const mkUser = (n, role, providerId, extra = {}) => ({
    id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `xf${n}@b3cfe.test`, phone: `09500000${String(n).padStart(2, '0')}`, providerId, ...extra
  });
  const provRoot = mkUser(1, 'provider', 'x-root');
  const provB1 = mkUser(2, 'provider', 'x-b1');
  const vetA = mkUser(3, 'vet', 'x-b1', { fullName: 'BS Một' });
  const vetB = mkUser(4, 'vet', 'x-b1', { fullName: 'BS Hai' });
  const vetX = mkUser(5, 'vet', 'x-bx', { fullName: XSS });
  state.users.push(provRoot, provB1, vetA, vetB, vetX);
  for (const [v, p] of [[vetA, 'x-b1'], [vetB, 'x-b1'], [vetX, 'x-bx']]) {
    state.vetFacilities.push({ vetId: v.id, providerId: p, status: 'active', workMode: 'shift', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  }
  const tok = (u) => makeToken(u, app.config);

  // vetA chỉ làm 07:00 vào thứ của ngày dV → các khung khác là vet_off
  const dV = d(6);
  const put = await app.call('PUT', '/vet/schedule', { token: tok(vetA), body: { providerId: 'x-b1', custom: true, weekly: [{ weekday: weekdayOf(dV), slots: ['07:00'] }] } });
  assert.equal(put.status, 200);

  const newCust = async () => {
    const c = await app.registerCustomer();
    const pet = await app.createPet(c.token);
    return { ...c, pet, session: { token: c.token, user: c.user } };
  };
  const book = async (c, serviceId, date, time, preferredVetId) => {
    const r = await app.call('POST', '/bookings', { token: c.token, body: { petId: c.pet.id, serviceId, date, time, ...(preferredVetId ? { preferredVetId } : {}) } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.data;
  };
  const confirm = async (b, prov = provRoot) => assert.equal((await app.call('PATCH', `/bookings/${b.id}/confirm`, { token: tok(prov), body: {} })).status, 200);
  const xferApi = (c, id, body) => app.call('POST', `/bookings/${id}/transfer-branch`, { token: c.token, body });

  const L = 'bookingList';
  const openDash = (c, extra = {}) => openPage(app, { html: 'customer-dashboard.html', session: c.session, now: NOW, ...extra });
  const html = (page) => page.el(L).innerHTML;
  const cardOf = (page, code) => html(page).split('<li class="booking-item').find((c) => c.includes(`Mã ${code}`)) || '';
  const panelCount = (page) => (html(page).match(/data-xfer-panel=/g) || []).length;
  const submitDisabled = (page) => /data-action="xfer-submit"[^>]*\sdisabled/.test(html(page));
  const openPanel = async (page, id) => { page.click(L, 'xfer-open', { bookingId: id }); await page.settle(150); };
  const change = (page, name, value) => page.fire(L, 'change', { name, value });
  const pickBranch = (p, v) => change(p, 'xfer-branch', v);
  const pickService = async (p, v) => { change(p, 'xfer-service', v); await p.settle(100); };
  const pickDate = async (p, v) => { change(p, 'xfer-date', v); await p.settle(350); };
  const pickTime = (p, v) => change(p, 'xfer-time', v);
  const pickVet = (p, v) => change(p, 'xfer-vet', v);
  const pressDialog = (page, n, act) => { const dlg = page.dialogs[n]; dlg.fire('click', { target: dlg.querySelector(`[data-act="${act}"]`) }); };
  const submitClick = (p) => p.click(L, 'xfer-submit', { bookingId: '' });
  const closeClick = (p) => p.click(L, 'xfer-close', {});
  const toasts = (p) => [...p.toastTitles(), ...p.toastMessages()].join(' | ');
  const bookingList = async (c) => (await app.call('GET', '/bookings', { token: c.token })).data.items;

  /** Chọn đủ chi nhánh → dịch vụ → ngày (chưa chọn giờ). */
  async function configure(page, { branch, service, date }) {
    pickBranch(page, branch);
    await pickService(page, service);
    await pickDate(page, date);
  }

  // ---------- (b) nút + một lệnh options + một bảng mỗi lúc ----------
  await t.test('(b) nút chỉ ở lịch pending/confirmed; bấm → ĐÚNG MỘT GET transfer-options; mở bảng thứ hai đóng bảng thứ nhất', async () => {
    const c = await newCust();
    const pend = await book(c, 'x-sv-root', d(3), '07:00');
    const conf = await book(c, 'x-sv-root', d(4), '07:00');
    await confirm(conf);
    const canc = await book(c, 'x-sv-root', d(5), '07:00');
    assert.equal((await app.call('PATCH', `/bookings/${canc.id}/cancel`, { token: c.token, body: {} })).status, 200);
    const done = await book(c, 'x-sv-root', d(7), '07:00');
    const noshow = await book(c, 'x-sv-root', d(8), '07:00');
    state.bookings.find((x) => x.id === done.id).status = 'completed';
    state.bookings.find((x) => x.id === noshow.id).status = 'no_show';

    const page = await openDash(c);
    assert.equal(page.getCalls('GET', '/transfer-options').length, 0, 'tải danh sách không được gọi transfer-options');
    const has = (b) => cardOf(page, b.code).includes('data-action="xfer-open"');
    assert.equal(has(pend), true, 'pending');
    assert.equal(has(conf), true, 'confirmed');
    assert.equal(has(canc), false, 'cancelled');
    assert.equal(has(done), false, 'completed');
    assert.equal(has(noshow), false, 'no_show');
    assert.ok(cardOf(page, canc.code).includes('Đã hủy'), 'chắc chắn đã lấy đúng thẻ');

    await openPanel(page, pend.id);
    let opts = page.getCalls('GET', '/transfer-options');
    assert.equal(opts.length, 1);
    assert.ok(opts[0].url.includes(`/bookings/${pend.id}/transfer-options`));
    assert.equal(panelCount(page), 1);
    assert.ok(html(page).includes(`data-xfer-panel="${pend.id}"`));

    await openPanel(page, conf.id);
    opts = page.getCalls('GET', '/transfer-options');
    assert.equal(opts.length, 2);
    assert.equal(panelCount(page), 1, 'chỉ một bảng mở');
    assert.ok(html(page).includes(`data-xfer-panel="${conf.id}"`));
    assert.ok(!html(page).includes(`data-xfer-panel="${pend.id}"`));
  });

  // ---------- (c) bốn lý do không chuyển được ----------
  await t.test('(c) transferable:false — bốn reason hiện thông điệp chữ, không có nút Xác nhận chuyển', async () => {
    const expectNoSubmit = (page, text) => {
      const h = html(page);
      assert.ok(h.includes(text), `thiếu thông điệp "${text}"`);
      assert.ok(!h.includes('data-action="xfer-submit"'), 'không được có nút Xác nhận chuyển');
      assert.ok(h.includes('data-action="xfer-close"'), 'phải có nút Đóng');
    };

    // limit: lịch đã chuyển 2 lần
    const cl = await newCust();
    const bl = await book(cl, 'x-sv-root', d(3), '14:00');
    assert.equal((await xferApi(cl, bl.id, { serviceId: 'x-sv-b1', date: d(3), time: '14:00' })).status, 200);
    assert.equal((await xferApi(cl, bl.id, { serviceId: 'x-sv-b2', date: d(3), time: '14:00' })).status, 200);
    let page = await openDash(cl);
    await openPanel(page, bl.id);
    expectNoSubmit(page, 'Mỗi lịch chỉ được chuyển tối đa 2 lần.');

    // too_late: lịch confirmed sát giờ (hôm nay 10:00, bây giờ 10:00)
    const ct = await newCust();
    const bt = await book(ct, 'x-sv-root', d(0), '14:00');
    // SLOT-0: không còn khung cách 10:00 đúng 30 phút; đưa lịch về giờ cũ 10:30 trên dữ liệu giả (lịch cũ vẫn tồn tại).
    app.testHelpers.state.bookings.find((x) => x.id === bt.id).time = '10:30';
    await confirm(bt);
    page = await openDash(ct);
    await openPanel(page, bt.id);
    expectNoSubmit(page, 'Lịch sát giờ hẹn nên không thể chuyển chi nhánh.');

    // no_branches: cơ sở độc lập
    const cn = await newCust();
    const bn = await book(cn, 'x-sv-solo', d(3), '14:00');
    page = await openDash(cn);
    await openPanel(page, bn.id);
    expectNoSubmit(page, 'Chưa có chi nhánh nào cùng chuỗi có dịch vụ tương đương.');

    // status: lịch hết hiệu lực sau khi trang đã tải
    const cs = await newCust();
    const bs = await book(cs, 'x-sv-root', d(3), '14:00');
    page = await openDash(cs);
    assert.ok(cardOf(page, bs.code).includes('data-action="xfer-open"'));
    assert.equal((await app.call('PATCH', `/bookings/${bs.id}/cancel`, { token: cs.token, body: {} })).status, 200);
    await openPanel(page, bs.id);
    expectNoSubmit(page, 'Lịch này không còn chuyển được.');

    // Đóng → bảng biến mất
    closeClick(page);
    assert.equal(panelCount(page), 0);
  });

  // ---------- (d) bảng chuyển được ----------
  await t.test('(d) chỉ chi nhánh cùng chuỗi + dịch vụ cùng loại; chênh lệch giá; slots/vets theo dịch vụ ĐÃ CHỌN; nút bật khi đủ lựa chọn', async () => {
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(3), '15:30'); // giá lịch hiện tại 100.000
    const page = await openDash(c);
    await openPanel(page, b.id);

    let h = html(page);
    assert.ok(h.includes('Lịch sẽ chuyển về trạng thái chờ xác nhận tại chi nhánh mới.'));
    assert.ok(/<fieldset[^>]*>\s*<legend[^>]*>Chi nhánh mới/.test(h), 'fieldset/legend chi nhánh');
    const branchIds = [...h.matchAll(/name="xfer-branch" value="([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(branchIds, ['x-b1', 'x-b2', 'x-bx']);
    for (const name of ['Chuỗi Khác', 'Độc Lập', 'Chi nhánh Ngừng', 'Chi nhánh Mẫu']) assert.ok(!h.includes(name), name);
    assert.ok(h.includes('Chi nhánh Một') && h.includes('Chi nhánh Hai') && h.includes('Quận x-b1'), 'tên + khu vực');
    assert.ok(!h.includes('name="xfer-service"'), 'chưa chọn chi nhánh thì chưa có dịch vụ');
    assert.ok(submitDisabled(page));

    // dịch vụ tương đương + chênh lệch giá (ba dạng)
    pickBranch(page, 'x-b1');
    h = html(page);
    const svcIds = [...h.matchAll(/name="xfer-service" value="([^"]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(svcIds, ['x-sv-b1', 'x-sv-b1-cheap', 'x-sv-b1-same']);
    assert.ok(h.includes('+50.000đ'), 'đắt hơn');
    assert.ok(h.includes(`${MINUS}20.000đ`), 'rẻ hơn');
    assert.ok(h.includes('Giá không đổi'), 'bằng giá');
    assert.ok(!h.includes('name="xfer-date"'), 'chưa chọn dịch vụ thì chưa có ngày');

    pickBranch(page, 'x-b2');
    h = html(page);
    assert.deepEqual([...h.matchAll(/name="xfer-service" value="([^"]+)"/g)].map((m) => m[1]), ['x-sv-b2'], 'dịch vụ spa khác Category không được hiện');
    assert.ok(h.includes('+20.000đ'));
    assert.ok(!h.includes('x-sv-b2-spa'));

    // chọn ngày → slots của dịch vụ ĐÃ CHỌN (b1), có bác sĩ → khối chọn bác sĩ
    const dateT = dV;
    pickBranch(page, 'x-b1');
    await pickService(page, 'x-sv-b1');
    assert.ok(html(page).includes('name="xfer-date"'));
    assert.ok(html(page).includes(`min="${today}"`), 'min = hôm nay');
    assert.equal(page.getCalls('GET', '/slots').length, 0, 'chưa chọn ngày thì chưa tải slots');
    await pickDate(page, dateT);
    assert.equal(page.getCalls('GET', `/services/x-sv-b1/slots?date=${dateT}`).length, 1);
    assert.equal(page.getCalls('GET', '/services/x-sv-b2/slots').length, 0, 'không tải slots của dịch vụ chưa chọn');
    assert.ok(page.getCalls('GET', '/services/x-sv-b1/vets?date=').length >= 1);
    h = html(page);
    assert.ok(h.includes('Chọn bác sĩ') && h.includes('Để cơ sở sắp xếp') && h.includes('BS Một') && h.includes('BS Hai'));
    assert.ok(/name="xfer-vet" value="" data-xfer-key="vet:auto" checked/.test(h), 'mặc định Để cơ sở sắp xếp');
    assert.ok(!h.includes('@') && !/\b09\d{8}\b/.test(h), 'không lộ email/SĐT');
    assert.ok(submitDisabled(page), 'chưa có giờ');

    pickTime(page, '08:30');
    assert.equal(submitDisabled(page), false, 'đủ dịch vụ + ngày + giờ → bật');

    // chọn bác sĩ chỉ làm 07:00 → lưới theo bác sĩ, giờ 08:30 bị bỏ chọn, nút tắt lại
    pickVet(page, vetA.id);
    h = html(page);
    assert.ok(h.includes('Bác sĩ không làm việc'));
    assert.ok(h.includes('Khung giờ đã chọn không còn khả dụng'));
    assert.ok(!/name="xfer-time"[^>]*checked/.test(h));
    assert.ok(submitDisabled(page));

    // về "Để cơ sở sắp xếp" → tải lại slots của cơ sở
    const before = page.getCalls('GET', '/services/x-sv-b1/slots').length;
    pickVet(page, '');
    await page.settle(300);
    assert.ok(page.getCalls('GET', '/services/x-sv-b1/slots').length > before);
    assert.ok(!html(page).includes('Bác sĩ không làm việc'));

    // đổi chi nhánh → bỏ chọn dịch vụ và giờ
    pickTime(page, '08:30');
    assert.equal(submitDisabled(page), false);
    pickBranch(page, 'x-b2');
    h = html(page);
    assert.ok(!/name="xfer-service"[^>]*checked/.test(h), 'dịch vụ bị bỏ chọn');
    assert.ok(!h.includes('name="xfer-time"'), 'giờ bị bỏ chọn, lưới biến mất');
    assert.ok(submitDisabled(page));

    // cơ sở không có bác sĩ: không có khối chọn bác sĩ
    await pickService(page, 'x-sv-b2');
    await pickDate(page, dateT);
    h = html(page);
    assert.ok(h.includes('name="xfer-time"'));
    assert.ok(!h.includes('Chọn bác sĩ') && !h.includes('name="xfer-vet"'), 'cơ sở không có bác sĩ');
  });

  // ---------- (e) gửi ----------
  await t.test('(e) hộp xác nhận thật (hủy → 0 lệnh gọi, bấm đúp chỉ một hộp); xác nhận → ĐÚNG MỘT POST {serviceId,date,time}; item thay bằng DTO mới, giữ vị trí', async () => {
    const c = await newCust();
    const bA = await book(c, 'x-sv-root', d(4), '07:00'); // đứng đầu danh sách
    const bB = await book(c, 'x-sv-root', d(9), '07:00'); // đứng sau; sau chuyển sẽ sớm hơn bA nhưng vị trí UI không đổi
    const page = await openDash(c);
    const posOf = (code) => html(page).indexOf(`Mã ${code}`);
    assert.ok(posOf(bA.code) < posOf(bB.code));
    const listCallsBefore = page.getCalls('GET', '/bookings?').length;

    await openPanel(page, bB.id);
    const dateS = d(2);
    await configure(page, { branch: 'x-b1', service: 'x-sv-b1', date: dateS });
    pickTime(page, '10:00');
    assert.equal(submitDisabled(page), false);

    submitClick(page);
    submitClick(page); // bấm đúp
    await page.settle(60);
    assert.equal(page.dialogs.length, 1, 'bấm đúp chỉ mở một hộp xác nhận');
    const text = page.dialogs[0]._subs.get('#confirmText').textContent;
    for (const piece of ['Chi nhánh Một', 'Khám x-sv-b1', '10:00', '150.000', 'Lịch sẽ cần chi nhánh mới xác nhận lại']) assert.ok(text.includes(piece), `hộp xác nhận thiếu "${piece}": ${text}`);
    assert.equal(page.dialogs[0]._subs.get('[data-act="ok"]').textContent, 'Xác nhận chuyển');
    assert.equal(page.dialogs[0]._subs.get('[data-act="cancel"]').textContent, 'Giữ lịch hiện tại');
    pressDialog(page, 0, 'cancel');
    await page.settle(450);
    assert.equal(page.getCalls('POST', '/transfer-branch').length, 0, 'hủy hộp → 0 lệnh gọi');
    assert.equal(panelCount(page), 1, 'hủy hộp không đóng bảng');

    submitClick(page);
    await page.settle(60);
    assert.equal(page.dialogs.length, 2);
    pressDialog(page, 1, 'ok');
    await page.settle(700);
    const posts = page.getCalls('POST', '/transfer-branch');
    assert.equal(posts.length, 1);
    assert.ok(posts[0].url.includes(`/bookings/${bB.id}/transfer-branch`));
    assert.deepEqual(posts[0].body, { serviceId: 'x-sv-b1', date: dateS, time: '10:00' }, 'không có preferredVetId khi chưa chọn bác sĩ');

    assert.equal(panelCount(page), 0, 'bảng đóng sau khi thành công');
    const card = cardOf(page, bB.code);
    assert.ok(card.includes('Khám x-sv-b1') && card.includes('Chi nhánh Một'), card.slice(0, 600));
    assert.ok(card.includes('Chờ xác nhận'), 'pending');
    assert.ok(card.includes('Đã chuyển từ Chuỗi Gốc'));
    assert.ok(card.includes('10:00'));
    assert.ok(toasts(page).includes('Đã chuyển lịch sang Chi nhánh Một. Chi nhánh sẽ xác nhận lại lịch của bạn.'), toasts(page));
    assert.ok(posOf(bA.code) < posOf(bB.code), 'vị trí trong danh sách giữ nguyên dù ngày đã sớm hơn');
    assert.equal(page.getCalls('GET', '/bookings?').length, listCallsBefore, 'không tải lại danh sách');
    // giá snapshot mới có trong DB (thẻ khách không hiển thị giá)
    const mine = (await bookingList(c)).find((x) => x.id === bB.id);
    assert.equal(mine.priceVnd, 150000);
    assert.equal(mine.status, 'pending');
    assert.equal(mine.serviceId, 'x-sv-b1');
  });

  await t.test('(e) có chọn bác sĩ → body có preferredVetId', async () => {
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '17:00');
    const page = await openDash(c);
    await openPanel(page, b.id);
    await configure(page, { branch: 'x-b1', service: 'x-sv-b1', date: d(5) });
    pickVet(page, vetB.id);
    pickTime(page, '17:00');
    submitClick(page);
    await page.settle(60);
    pressDialog(page, 0, 'ok');
    await page.settle(700);
    const posts = page.getCalls('POST', '/transfer-branch');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { serviceId: 'x-sv-b1', date: d(5), time: '17:00', preferredVetId: vetB.id });
    assert.ok(cardOf(page, b.code).includes('Bác sĩ đề nghị: BS Hai'));
  });

  // ---------- (f) lỗi ----------
  await t.test('(f) 409 kín chỗ: thông điệp server TRONG bảng, bảng không đóng, slots tải lại, giờ bị bỏ chọn, giữ chi nhánh/dịch vụ/ngày', async () => {
    const c = await newCust();
    const rival = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '15:30');
    const page = await openDash(c);
    await openPanel(page, b.id);
    const dateF = d(7);
    await configure(page, { branch: 'x-b2', service: 'x-sv-b2', date: dateF });
    pickTime(page, '17:00');
    submitClick(page);
    await page.settle(60);
    // đối thủ giành khung 15:00 (sức chứa 1) trước khi khách xác nhận
    await book(rival, 'x-sv-b2', dateF, '17:00');
    const slotsBefore = page.getCalls('GET', '/services/x-sv-b2/slots').length;
    pressDialog(page, 0, 'ok');
    await page.settle(800);

    assert.equal(page.getCalls('POST', '/transfer-branch').length, 1);
    const msg = 'Khung giờ này đã đủ chỗ. Vui lòng chọn khung giờ khác.';
    assert.equal(panelCount(page), 1, 'bảng không đóng');
    assert.ok(html(page).includes(msg), 'thông điệp server hiện trong bảng');
    assert.ok(page.getCalls('GET', '/services/x-sv-b2/slots').length > slotsBefore, 'slots phải được tải lại');
    const h = html(page);
    assert.ok(!/name="xfer-time"[^>]*checked/.test(h), 'giờ bị bỏ chọn');
    assert.ok(/name="xfer-branch" value="x-b2"[^>]*checked/.test(h), 'giữ chi nhánh');
    assert.ok(/name="xfer-service" value="x-sv-b2"[^>]*checked/.test(h), 'giữ dịch vụ');
    assert.ok(h.includes(`value="${dateF}"`), 'giữ ngày');
    assert.ok(/name="xfer-time" value="17:00"[^>]*disabled/.test(h) && h.includes('Hết chỗ'), 'khung 17:00 hiện trạng thái Hết chỗ (SLOT-C)');
    assert.ok(submitDisabled(page));
    // lịch không bị đổi
    assert.equal((await bookingList(c)).find((x) => x.id === b.id).providerId, 'x-root');
  });

  await t.test('(f) 409 vet_slot_taken (hai khách thật): thông điệp server, vets + slots tải lại, giờ bị bỏ, giữ bác sĩ', async () => {
    const c = await newCust();
    const rival = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '08:30');
    const page = await openDash(c);
    await openPanel(page, b.id);
    const dateF = d(8);
    await configure(page, { branch: 'x-b1', service: 'x-sv-b1', date: dateF });
    pickVet(page, vetB.id);
    pickTime(page, '14:00');
    submitClick(page);
    await page.settle(60);
    await book(rival, 'x-sv-b1', dateF, '14:00', vetB.id); // vetB bị giữ
    const slotsBefore = page.getCalls('GET', '/services/x-sv-b1/slots').length;
    const vetsBefore = page.getCalls('GET', '/services/x-sv-b1/vets').length;
    pressDialog(page, 0, 'ok');
    await page.settle(800);

    const msg = 'Bác sĩ đã kín khung giờ này, vui lòng chọn khung khác hoặc bác sĩ khác.';
    assert.equal(panelCount(page), 1);
    assert.ok(html(page).includes(msg), 'thông điệp server trong bảng');
    assert.ok(page.getCalls('GET', '/services/x-sv-b1/vets').length > vetsBefore, 'vets tải lại');
    assert.ok(page.getCalls('GET', '/services/x-sv-b1/slots').length > slotsBefore, 'slots tải lại');
    const h = html(page);
    assert.ok(!/name="xfer-time"[^>]*checked/.test(h), 'giờ bị bỏ chọn');
    assert.ok(new RegExp(`name="xfer-vet" value="${vetB.id}"[^>]*checked`).test(h), 'giữ bác sĩ');
    assert.ok(h.includes('Bác sĩ đã có lịch'), 'lưới theo bác sĩ báo bận');
  });

  await t.test('(f) 409 transfer_limit / not_transferable / transfer_too_late: thông điệp server + tải lại transfer-options', async () => {
    // transfer_limit: hai lần chuyển xảy ra ở kênh khác khi bảng đang mở
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '17:00');
    let page = await openDash(c);
    await openPanel(page, b.id);
    await configure(page, { branch: 'x-b2', service: 'x-sv-b2', date: d(9) });
    pickTime(page, '08:30');
    assert.equal((await xferApi(c, b.id, { serviceId: 'x-sv-b1', date: d(4), time: '10:00' })).status, 200);
    assert.equal((await xferApi(c, b.id, { serviceId: 'x-sv-b2', date: d(4), time: '15:30' })).status, 200);
    const optsBefore = page.getCalls('GET', '/transfer-options').length;
    submitClick(page);
    await page.settle(60);
    pressDialog(page, 0, 'ok');
    await page.settle(800);
    assert.equal(page.getCalls('POST', '/transfer-branch').length, 1);
    assert.ok(page.getCalls('GET', '/transfer-options').length > optsBefore, 'tải lại transfer-options');
    let h = html(page);
    assert.ok(h.includes('Mỗi lịch hẹn chỉ được chuyển tối đa 2 lần.'), 'thông điệp server');
    assert.ok(h.includes('Mỗi lịch chỉ được chuyển tối đa 2 lần.'), 'trạng thái không chuyển được');
    assert.ok(!h.includes('data-action="xfer-submit"'));

    // not_transferable: lịch bị hủy khi bảng đang mở
    const c2 = await newCust();
    const b2 = await book(c2, 'x-sv-root', d(4), '14:00');
    page = await openDash(c2);
    await openPanel(page, b2.id);
    await configure(page, { branch: 'x-b2', service: 'x-sv-b2', date: d(10) });
    pickTime(page, '08:30');
    assert.equal((await app.call('PATCH', `/bookings/${b2.id}/cancel`, { token: c2.token, body: {} })).status, 200);
    submitClick(page);
    await page.settle(60);
    pressDialog(page, 0, 'ok');
    await page.settle(800);
    h = html(page);
    assert.ok(h.includes('Chỉ lịch đang chờ hoặc đã xác nhận mới có thể chuyển sang chi nhánh khác.'), 'thông điệp server');
    assert.ok(h.includes('Lịch này không còn chuyển được.'));

    // transfer_too_late: đồng hồ máy chủ nhích sát giờ hẹn khi bảng đang mở
    const c3 = await newCust();
    const b3 = await book(c3, 'x-sv-root', d(0), '14:00');
    await confirm(b3);
    page = await openDash(c3);
    await openPanel(page, b3.id);
    await configure(page, { branch: 'x-b2', service: 'x-sv-b2', date: d(11) });
    pickTime(page, '08:30');
    const savedClock = app.clock.current;
    app.clock.current = new Date('2026-06-10T06:30:00.000Z'); // 13:30 giờ VN: còn 30 phút < cửa sổ hủy
    try {
      submitClick(page);
      await page.settle(60);
      pressDialog(page, 0, 'ok');
      await page.settle(800);
    } finally { app.clock.current = savedClock; }
    h = html(page);
    assert.ok(h.includes('Lịch sát giờ hẹn hoặc đã qua giờ, không thể chuyển sang chi nhánh khác.'), 'thông điệp server');
    assert.ok(h.includes('Lịch sát giờ hẹn nên không thể chuyển chi nhánh.'), 'đã tải lại options');
    assert.ok(!h.includes('data-action="xfer-submit"'));
  });

  await t.test('(f) 404: Toast, đóng bảng, danh sách tải lại từ trang đầu', async () => {
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '10:00');
    const page = await openDash(c);
    await openPanel(page, b.id);
    await configure(page, { branch: 'x-b1', service: 'x-sv-b1', date: d(12) });
    pickTime(page, '08:30');
    const listBefore = page.getCalls('GET', '/bookings?').length;
    const svc = state.services.find((x) => x.id === 'x-sv-b1');
    svc.active = false; svc.isActive = false; // dịch vụ đích bị ngừng khi khách đang chọn
    try {
      submitClick(page);
      await page.settle(60);
      pressDialog(page, 0, 'ok');
      await page.settle(900);
    } finally { svc.active = true; svc.isActive = true; }
    assert.equal(page.getCalls('POST', '/transfer-branch').length, 1);
    assert.ok(toasts(page).includes('Lịch hẹn hoặc dịch vụ không còn khả dụng'), toasts(page));
    assert.equal(panelCount(page), 0, 'bảng đóng');
    const reloads = page.getCalls('GET', '/bookings?');
    assert.equal(reloads.length, listBefore + 1, 'danh sách tải lại');
    assert.ok(/page=1\b/.test(reloads[reloads.length - 1].url), 'từ trang đầu');
  });

  await t.test('(f) 422 errors.preferredVetId / errors.serviceId gắn đúng ô', async () => {
    const ghost = uid(999);
    const fetchOverride = async (method, url) => {
      if (method === 'GET' && /\/services\/x-sv-b1\/vets\?/.test(url)) {
        const real = await (await globalThis.fetch(url)).json();
        real.data.vets.push({ vetId: ghost, fullName: 'BS Ma', slots: real.data.vets[0].slots.map((s) => ({ time: s.time, available: true, reason: null })) });
        return new Response(JSON.stringify(real), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return null;
    };
    // preferredVetId
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '15:30');
    let page = await openDash(c, { fetchOverride });
    await openPanel(page, b.id);
    await configure(page, { branch: 'x-b1', service: 'x-sv-b1', date: d(13) });
    pickVet(page, ghost);
    pickTime(page, '17:00');
    submitClick(page);
    await page.settle(60);
    pressDialog(page, 0, 'ok');
    await page.settle(800);
    let h = html(page);
    assert.ok(h.includes('Bác sĩ không hợp lệ cho cơ sở này.'), 'lỗi gắn vào khối bác sĩ');
    assert.equal(panelCount(page), 1);
    assert.ok(/name="xfer-vet" value="" data-xfer-key="vet:auto" checked/.test(h), 'về Để cơ sở sắp xếp');

    // serviceId: dịch vụ khác Category bị chèn vào danh sách (kịch bản máy chủ đổi luật sau khi tải)
    const fetchOverride2 = async (method, url, init) => {
      if (method === 'GET' && /\/transfer-options$/.test(url)) {
        const res = await globalThis.fetch(url, init);
        const real = await res.json();
        const br = real.data.branches.find((x) => x.providerId === 'x-b2');
        br.services.push({ id: 'x-sv-b2-spa', name: 'Dịch vụ spa chèn', category: 'grooming', priceVnd: 100000, unit: 'lượt' });
        return new Response(JSON.stringify(real), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return null;
    };
    const c2 = await newCust();
    const b2 = await book(c2, 'x-sv-root', d(4), '10:00');
    page = await openDash(c2, { fetchOverride: fetchOverride2 });
    await openPanel(page, b2.id);
    await configure(page, { branch: 'x-b2', service: 'x-sv-b2-spa', date: d(13) });
    pickTime(page, '17:00');
    submitClick(page);
    await page.settle(60);
    pressDialog(page, 0, 'ok');
    await page.settle(800);
    h = html(page);
    assert.ok(h.includes('Dịch vụ không tương đương.'), h.slice(0, 800));
    assert.equal(panelCount(page), 1);
    assert.ok(/<legend[^>]*>Dịch vụ tương đương<\/legend>[\s\S]*?Dịch vụ không tương đương\.[\s\S]*?<legend[^>]*>Giờ hẹn mới/.test(h), 'lỗi nằm trong nhóm dịch vụ');
  });

  // ---------- (g) hiển thị sau chuyển ----------
  await t.test('(g) thẻ khách "Đã chuyển từ …"; provider đích thấy huy hiệu + "Cần xác nhận lại"; provider cũ không còn thấy lịch', async () => {
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '08:30');
    await confirm(b);
    const dateG = d(6);
    const r = await xferApi(c, b.id, { serviceId: 'x-sv-b1', date: dateG, time: '14:00' });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const dash = await openDash(c);
    const card = cardOf(dash, b.code);
    assert.ok(card.includes('Đã chuyển từ Chuỗi Gốc'), card.slice(0, 500));

    const sessionOf = (u) => ({ token: tok(u), user: { id: u.id, role: 'provider', fullName: u.fullName, email: u.email } });
    const range = `?from=${today}&to=${addDays(today, 20)}`;
    const provCard = (page) => (page.el('providerBookingList').innerHTML.split('<li class="pet-row').find((x) => x.includes(`Mã ${b.code}`)) || '');

    const pB1 = await openPage(app, { html: 'provider-bookings.html', session: sessionOf(provB1), now: NOW, search: range });
    let pc = provCard(pB1);
    assert.ok(pc.includes('Chuyển từ chi nhánh khác'), pB1.el('providerBookingList').innerHTML.slice(0, 400));
    assert.ok(pc.includes('Cần xác nhận lại'));
    assert.ok(/<strong>Chuyển từ<\/strong> Chuỗi Gốc lúc \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/.test(pc), pc);
    assert.ok(pc.includes('Chờ xác nhận'), 'trạng thái chữ');

    const pRoot = await openPage(app, { html: 'provider-bookings.html', session: sessionOf(provRoot), now: NOW, search: range });
    assert.ok(!pRoot.el('providerBookingList').innerHTML.includes(`Mã ${b.code}`), 'cơ sở cũ không còn thấy lịch');

    // Luật/nút xác nhận hiện có không đổi: xác nhận → hết "Cần xác nhận lại", vẫn có huy hiệu "Chuyển từ"
    pB1.click('providerBookingList', 'confirm', { id: b.id });
    await pB1.settle(500);
    pc = provCard(pB1);
    assert.ok(!pc.includes('Cần xác nhận lại'));
    assert.ok(pc.includes('Chuyển từ chi nhánh khác'));
    assert.ok(pc.includes('Đã xác nhận'));
  });

  // ---------- (h) XSS ----------
  await t.test('(h) XSS: tên chi nhánh/dịch vụ/bác sĩ hiển thị thành chữ ở bảng, thẻ khách và thẻ provider', async () => {
    const c = await newCust();
    const b = await book(c, 'x-sv-root', d(4), '17:00');
    const page = await openDash(c);
    await openPanel(page, b.id);
    pickBranch(page, 'x-bx');
    let h = html(page);
    assert.ok(h.includes('&lt;img src=x onerror=alert(1)&gt;') && !h.includes('<img src=x'), 'chi nhánh + dịch vụ trong bảng');
    await pickService(page, 'x-sv-bx');
    await pickDate(page, d(14));
    h = html(page);
    assert.ok(h.includes('BS Ma') === false);
    assert.ok(!h.includes('<img src=x') && h.includes('&lt;img'), 'bác sĩ trong bảng');
    assert.ok(/name="xfer-vet" value="[^"]+"/.test(h), 'khối bác sĩ của chi nhánh XSS có hiện');

    // thẻ khách: chuyển tới chi nhánh XSS, rồi sang chi nhánh Một → "Đã chuyển từ <XSS>"
    assert.equal((await xferApi(c, b.id, { serviceId: 'x-sv-bx', date: d(4), time: '14:00' })).status, 200);
    let dash = await openDash(c);
    let card = cardOf(dash, b.code);
    assert.ok(card.includes('&lt;img') && !card.includes('<img src=x'), 'thẻ khách (tên cơ sở/dịch vụ XSS)');
    assert.equal((await xferApi(c, b.id, { serviceId: 'x-sv-b1', date: d(4), time: '15:30' })).status, 200);
    dash = await openDash(c);
    card = cardOf(dash, b.code);
    assert.ok(card.includes('Đã chuyển từ &lt;img') && !card.includes('<img src=x'), 'thẻ khách "Đã chuyển từ"');

    const provSession = { token: tok(provB1), user: { id: provB1.id, role: 'provider', fullName: provB1.fullName, email: provB1.email } };
    const prov = await openPage(app, { html: 'provider-bookings.html', session: provSession, now: NOW, search: `?from=${today}&to=${addDays(today, 20)}` });
    const ph = prov.el('providerBookingList').innerHTML.split('<li class="pet-row').find((x) => x.includes(`Mã ${b.code}`)) || '';
    assert.ok(ph.includes('Chuyển từ</strong> &lt;img') && !ph.includes('<img src=x'), ph.slice(0, 600));
  });
});
