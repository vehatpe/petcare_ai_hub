'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const { startTestApp } = require('./helpers/harness');

const customerJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/pages/dashboard-customer.js'), 'utf8');
const transferPanelJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/pages/booking-transfer-panel.js'), 'utf8');
const providerBookingsJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/pages/provider-bookings.js'), 'utf8');
const bookingServiceJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/services/booking.service.js'), 'utf8');
const headerJs = fs.readFileSync(path.resolve(__dirname, '../../frontend/js/components/header.js'), 'utf8');

function createDom() {
  const els = new Map();
  class El {
    constructor(id = '', tag = 'DIV') {
      this.id = id;
      this.tagName = tag.toUpperCase();
      this._html = '';
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.dataset = {};
      this.attrs = new Map();
      this._listeners = new Map();
      this.classList = {
        _s: new Set(),
        add: (...c) => c.forEach((x) => this.classList._s.add(x)),
        remove: (...c) => c.forEach((x) => this.classList._s.delete(x)),
        toggle: (c, f) => (f ? this.classList._s.add(c) : this.classList._s.delete(c)),
        contains: (c) => this.classList._s.has(c)
      };
    }
    set innerHTML(v) { this._html = String(v ?? ''); }
    get innerHTML() { return this._html; }
    set textContent(v) { this._text = String(v ?? ''); this._html = this._text; }
    get textContent() { return this._text; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    addEventListener(t, fn) {
      if (!this._listeners.has(t)) this._listeners.set(t, []);
      this._listeners.get(t).push(fn);
    }
    removeEventListener() {}
    async dispatch(t, ev = {}) {
      const e = { type: t, target: this, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of this._listeners.get(t) || []) await fn(e);
    }
    querySelectorAll() { return []; }
    querySelector(sel) {
      if (!this._queried) this._queried = new Map();
      if (!this._queried.has(sel)) this._queried.set(sel, new El(sel));
      return this._queried.get(sel);
    }
    closest() { return null; }
    appendChild(child) {
      if (!this._children) this._children = [];
      this._children.push(child);
    }
    focus() {}
    remove() {}
  }

  const getEl = (id, tag = 'DIV') => {
    if (!els.has(id)) els.set(id, new El(id, tag));
    return els.get(id);
  };

  const docListeners = new Map();
  const document = {
    body: new El('body', 'BODY'),
    activeElement: null,
    getElementById: (id) => getEl(id),
    querySelector: (sel) => (sel === '.main-nav' ? getEl('__mainNav', 'NAV') : null),
    querySelectorAll: (sel) => {
      if (sel === '[data-auth-slot="header"]') return [getEl('__headerSlot')];
      if (sel === '[data-auth-slot="footer-account"]') return [getEl('__footerSlot')];
      return [];
    },
    createElement: (tag) => new El('', tag),
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener: () => {}
  };

  const fireReady = async () => {
    for (const fn of (docListeners.get('DOMContentLoaded') || [])) {
      await fn();
    }
    await new Promise((r) => setTimeout(r, 60));
  };

  return { document, getEl, fireReady };
}

function makeFmt() {
  return {
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    firstName: (s) => String(s || '').trim().split(/\s+/).pop() || '',
    initials: (s) => String(s || 'U').slice(0, 2).toUpperCase(),
    dateLong: (d) => String(d || ''),
    dateShort: (d) => String(d || ''),
    dateTime: (d) => String(d || ''), // R3: hạn xác nhận (expiresAt) được định dạng bằng Fmt.dateTime
    parseDate: (d) => (d ? new Date(`${d}T00:00:00Z`) : null),
    todayIso: () => '2026-06-15',
    vnd: (n) => `${Number(n || 0).toLocaleString('vi-VN')} đ`
  };
}

test('S15 Contract: Customer bookings, Provider bookings, and Header nav', async (t) => {
  const app = await startTestApp({ now: '2026-06-15T03:00:00.000Z' }); // 10:00 VN
  t.after(app.close);
  const { call } = app;
  const { state } = app.testHelpers;

  state.providers.push({ id: 'prov-s15', name: 'Phòng khám S15', area: 'Q1', isSample: false, isActive: true });
  state.providers.push({ id: 'prov-sample-s15', name: 'Cơ sở Mẫu S15', area: 'Q3', isSample: true, isActive: true });
  const svcId = crypto.randomUUID();
  const svcSampleId = crypto.randomUUID();
  state.services.push({ id: svcId, providerId: 'prov-s15', category: 'medical', name: 'Khám S15', priceVnd: 150000, slotCapacity: 3, isActive: true });
  state.services.push({ id: svcSampleId, providerId: 'prov-sample-s15', category: 'medical', name: 'Khám Mẫu S15', priceVnd: 100000, slotCapacity: 3, isActive: true });

  const { token: custToken } = await app.registerCustomer({ email: 'cust@s15.vn', phone: '0909151515' });
  const pet = await app.createPet(custToken, { name: 'Bông', species: 'dog' });

  const pwHash = bcrypt.hashSync('matkhau123', 4);
  const provId = crypto.randomUUID();
  await app.testHelpers.addStaff('provider', {
    id: provId, email: 'prov@s15.vn', phone: '0988151515', fullName: 'Chủ S15', status: 'active', providerId: 'prov-s15', passwordHash: pwHash
  });
  const provUser = state.users.find((u) => u.id === provId);
  if (provUser) { provUser.providerId = 'prov-s15'; provUser.status = 'active'; }
  const provToken = (await call('POST', '/auth/login', { body: { identifier: 'prov@s15.vn', password: 'matkhau123' } })).data.token;

  const vetId = crypto.randomUUID();
  await app.testHelpers.addStaff('vet', {
    id: vetId, email: 'vet@s15.vn', phone: '0977151515', fullName: 'BS. Minh S15', status: 'active', providerId: 'prov-s15', passwordHash: pwHash
  });
  const vetUser = state.users.find((u) => u.id === vetId);
  if (vetUser) { vetUser.providerId = 'prov-s15'; vetUser.status = 'active'; }

  // Tạo 3 lịch: b1 (confirmed >= 2h: 14:00, gán BS. Minh S15), b2 (cancelled by provider: 15:30), b3 (sample pending: 16:00)
  const b1Res = await call('POST', '/bookings', { token: custToken, body: { petId: pet.id, serviceId: svcId, date: '2026-06-15', time: '14:00' } });
  const b2Res = await call('POST', '/bookings', { token: custToken, body: { petId: pet.id, serviceId: svcId, date: '2026-06-15', time: '15:30' } });
  const b3Res = await call('POST', '/bookings', { token: custToken, body: { petId: pet.id, serviceId: svcSampleId, date: '2026-06-16', time: '07:00' } });
  assert.equal(b1Res.status, 201);
  assert.equal(b2Res.status, 201);
  assert.equal(b3Res.status, 201);
  const b1 = b1Res.data;
  const b2 = b2Res.data;

  await call('PATCH', `/bookings/${b1.id}/confirm`, { token: provToken });
  await call('PATCH', `/bookings/${b1.id}/vet`, { token: provToken, body: { vetId } });
  await call('PATCH', `/bookings/${b2.id}/cancel`, { token: provToken, body: { reason: 'Bác sĩ bận đột xuất' } });

  const custBookingsData = (await call('GET', '/bookings', { token: custToken })).data;
  const provBookingsData = (await call('GET', '/provider/bookings', { token: provToken })).data;

  await t.test('Customer dashboard renders real statuses, cancelReason, sample label, and 2h rule', async () => {
    const { document, getEl, fireReady } = createDom();
    const toasts = [];
    let reloadCount = 0;

    const ctx = vm.createContext({
      window: {},
      document,
      Fmt: makeFmt(),
      Toast: { show: (m) => toasts.push(m) },
      Dialog: { confirm: async () => true },
      Panel: {
        load: async (el, loader, render) => {
          const data = await loader();
          render(data);
        }
      },
      AuthService: { currentUser: () => ({ id: 'u1', role: 'customer', fullName: 'Nguyễn An' }), isLoggedIn: () => true },
      PetService: { MAX_PETS_PER_OWNER: 10, SEX_LABEL: {}, NEUTER_LABEL: {}, list: async () => [pet], summary: () => 'Chó' },
      DashboardService: { customer: async () => ({ petCount: 1, bookings: { total: 3, upcomingCount: 2, next: b1 }, vaccines: { overdueCount: 0, dueSoonCount: 0, nextDue: null } }) },
      Api: {
        get: async (url, _query, opts) => {
          if (url === '/bookings') {
            reloadCount++;
            if (opts && opts.withMeta) {
              const items = custBookingsData.items || custBookingsData;
              return { data: custBookingsData, meta: { page: 1, limit: 20, total: items.length, totalPages: 1 } };
            }
            return custBookingsData;
          }
          return [];
        },
        patch: async () => {
          const err = new Error('Lịch sát giờ hẹn, vui lòng liên hệ cơ sở.');
          err.code = 'cancel_window';
          err.status = 409;
          throw err;
        }
      },
      Date: class extends Date {
        static now() { return Date.parse('2026-06-15T03:00:00.000Z'); } // 10:00 VN
      },
      URLSearchParams,
      console
    });
    ctx.window = ctx;
    vm.runInContext(bookingServiceJs, ctx);
    vm.runInContext(transferPanelJs, ctx); // dashboard-customer.js dùng window.BookingTransferPanel (tải trước trong HTML)
    vm.runInContext(customerJs, ctx);
    await fireReady();

    const html = getEl('bookingList').innerHTML;
    assert.ok(html.includes('Đã xác nhận'), 'must show confirmed label');
    assert.ok(html.includes('Cơ sở đã hủy: Bác sĩ bận đột xuất'), 'must show provider cancel reason');
    assert.ok(html.includes('Cơ sở minh họa — lịch chỉ để trải nghiệm, không được xác nhận'), 'must show sample label');
    assert.ok(html.includes(`data-cancel-booking="${b1.id}"`), 'confirmed >= 2h must show cancel button');
    assert.ok(reloadCount >= 1);
  });

  await t.test('Provider bookings renders summary, actions, and handles 403 vs facility_inactive', async () => {
    const { document, getEl, fireReady } = createDom();
    getEl('providerLockBanner').hidden = true;
    const toasts = [];
    const ctx = vm.createContext({
      window: {},
      location: { search: '' },
      document,
      Fmt: makeFmt(),
      Toast: { show: (m) => toasts.push(m) },
      Dialog: { confirm: async () => true },
      Panel: {
        load: async (el, loader, render) => {
          const data = await loader();
          render(data);
        }
      },
      AuthService: { currentUser: () => ({ id: provId, role: 'provider', fullName: 'Chủ S15' }) },
      BookingService: {
        STATUS: {
          pending: { label: 'Chờ xác nhận', badge: 'badge-warning' },
          confirmed: { label: 'Đã xác nhận', badge: 'badge-success' },
          completed: { label: 'Đã hoàn tất', badge: 'badge-mint' },
          cancelled: { label: 'Đã hủy', badge: 'badge-danger' },
          no_show: { label: 'Vắng mặt', badge: 'badge-danger' }
        }
      },
      Pager: { render: () => '', bind: () => {} },
      Api: {
        get: async (url, _query, opts) => {
          if (url === '/provider/profile') return { isActive: true };
          if (url.includes('/assignable-vets')) return [{ vetId, fullName: 'BS. Minh S15', remainingMinutes: 90, canAssign: true }];
          if (url.startsWith('/provider/vets')) return { vets: [{ id: vetId, fullName: 'BS. Minh S15', status: 'active' }] };
          if (url.startsWith('/provider/bookings')) {
            if (opts && opts.withMeta) {
              const items = provBookingsData.items || [];
              return { data: provBookingsData, meta: { page: 1, limit: 20, total: items.length, totalPages: 1 } };
            }
            return provBookingsData;
          }
          return {};
        },
        patch: async () => ({})
      },
      URLSearchParams,
      setTimeout,
      clearTimeout,
      console
    });
    ctx.window = ctx;
    vm.runInContext(providerBookingsJs, ctx);
    await fireReady();

    const listHtml = getEl('providerBookingList').innerHTML;
    assert.ok(listHtml.includes('Khám S15'), `listHtml was: ${listHtml.slice(0, 200)}`);
    assert.ok(listHtml.includes('data-action="complete"'));
    assert.equal(getEl('providerLockBanner').hidden, true, 'active facility must not be locked');

    // 1. Tên bác sĩ được gán hiển thị đúng trên DOM (không hiện "Chưa gán" cho b1)
    assert.ok(listHtml.includes('BS. Minh S15'), 'assigned vet name must be rendered');
    const b1RowHtml = listHtml.split(`data-booking-id="${b1.id}"`)[1].split('</li>')[0];
    assert.ok(!b1RowHtml.includes('Chưa gán'), 'assigned booking must not show Chưa gán');

    // 2. Mở modal gán bác sĩ cho b1 -> <select> chọn sẵn đúng vet.id
    const clickHandlers = getEl('providerBookingList')._listeners.get('click') || [];
    assert.ok(clickHandlers.length > 0, 'providerBookingList must have click listener');
    clickHandlers[0]({
      target: {
        closest: (sel) => (sel === '[data-action]' ? { dataset: { action: 'assign-vet', id: b1.id } } : null)
      }
    });
    const modalEl = (document.body._children || []).pop();
    assert.ok(modalEl, 'assign-vet modal must be appended to body');
    await new Promise((r) => setTimeout(r, 30)); // SLOT-C: danh sách bác sĩ nạp bất đồng bộ từ assignable-vets
    assert.ok(
      modalEl.innerHTML.includes(`<option value="${vetId}" selected>BS. Minh S15 — còn 90 phút</option>`),
      'assign-vet modal must preselect current vet.id'
    );

    // 3. Summary strip: Tổng lịch = tổng 5 khóa, có Đã hủy và Vắng mặt
    const s = provBookingsData.summary || {};
    const expectedTotal = (s.pending || 0) + (s.confirmed || 0) + (s.completed || 0) + (s.cancelled || 0) + (s.no_show || 0);
    const summaryHtml = getEl('bookingSummaryStrip').innerHTML;
    assert.ok(summaryHtml.includes(`<span class="today-label">Tổng lịch</span><strong>${expectedTotal}</strong>`), 'Tổng lịch must equal sum of 5 keys');
    assert.ok(summaryHtml.includes(`<span class="today-label">Đã hủy</span><strong>${s.cancelled || 0}</strong>`), 'Đã hủy must be rendered');
    assert.ok(summaryHtml.includes(`<span class="today-label">Vắng mặt</span><strong>${s.no_show || 0}</strong>`), 'Vắng mặt must be rendered');
  });

  await t.test('Header nav (H1): Customer có Lịch hẹn của tôi trong nhóm "Của tôi" của menu chính (không còn ở avatar/chân trang); Provider có 8 liên kết (2 liên kết + 3 nhóm)', () => {
    const { document, getEl } = createDom();
    const navEl = getEl('__mainNav', 'NAV');
    navEl.innerHTML = '<a href="services.html">Dịch vụ</a><a href="providers.html">Cơ sở</a>';

    let currentRole = 'customer';
    const ctx = vm.createContext({
      window: { location: { pathname: '/pages/provider-bookings.html' }, addEventListener: () => {}, matchMedia: () => ({ addEventListener: () => {} }) },
      document,
      Fmt: makeFmt(),
      AuthService: {
        currentUser: () => ({ id: 'u1', role: currentRole, fullName: 'Test User', email: 't@t.vn' }),
        pageUrl: (f) => f,
        homeUrl: () => '../index.html',
        refresh: () => {}
      },
      console
    });
    vm.runInContext(headerJs, ctx);

    // Customer check
    // H1: liên kết nghiệp vụ chuyển hết vào menu chính; avatar/chân trang chỉ còn việc tài khoản
    assert.ok(!getEl('__headerSlot').innerHTML.includes('Lịch hẹn của tôi'), 'menu avatar không còn liên kết nghiệp vụ');
    assert.ok(!getEl('__footerSlot').innerHTML.includes('Lịch hẹn của tôi'), 'chân trang không lặp từng mục nghiệp vụ');
    assert.ok(navEl.innerHTML.includes('Lịch hẹn của tôi'), 'nhóm "Của tôi" của menu chính có Lịch hẹn của tôi');

    // Provider check: 8 liên kết = Trang chủ + Tổng quan + 3 nhóm x 2 mục (H1: nhóm thả xuống, bỏ "Quản lý bác sĩ")
    currentRole = 'provider';
    ctx.window.addEventListener = () => {};
    vm.runInContext(headerJs, ctx);
    const navLinks = (navEl.innerHTML.match(/<a /g) || []).length;
    assert.equal(navLinks, 8, 'Provider main-nav must have exactly 8 links (2 + 3 groups x 2)');
    const navHrefs = [...navEl.innerHTML.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(/provider-dashboard\.html$/.test(navHrefs[1]), 'Tổng quan đứng thứ 2, sau Trang chủ');
    assert.ok(/provider-bookings\.html$/.test(navHrefs[2]), 'Lịch hẹn đứng sau Tổng quan');
    assert.ok(navEl.innerHTML.includes('provider-bookings.html'));
    assert.ok(navHrefs.some((h) => /provider-schedule\.html$/.test(h)), 'Giờ làm việc có trong main-nav');
    assert.ok(navHrefs.some((h) => /provider-vet-links\.html$/.test(h)), 'Liên kết bác sĩ có trong main-nav');
  });

  await t.test('Dialog CSS contract & cancel modal DOM behavior', async () => {
    const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../frontend/css/components.css'), 'utf8');
    const backdropMatch = componentsCss.match(/\.dialog-backdrop\s*\{[^}]*\}/);
    assert.ok(backdropMatch, 'components.css must define .dialog-backdrop');
    assert.ok(/position:\s*fixed/.test(backdropMatch[0]), '.dialog-backdrop must have position: fixed');
    assert.ok(/inset:\s*0/.test(backdropMatch[0]), '.dialog-backdrop must have inset: 0');
    assert.ok(/z-index:\s*\d+/.test(backdropMatch[0]), '.dialog-backdrop must have z-index');
    assert.ok(/\.dialog-actions\s*\{/.test(componentsCss), 'components.css must define .dialog-actions');

    for (const [name, src] of [['dashboard-customer.js', customerJs], ['provider-bookings.js', providerBookingsJs]]) {
      assert.ok(src.includes('dialog-backdrop'), `${name} must use .dialog-backdrop`);
      assert.ok(src.includes('dialog-actions'), `${name} must use .dialog-actions`);
    }

    const { document, getEl } = createDom();
    const docListeners = new Map();
    document.addEventListener = (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    };
    document.removeEventListener = (ev, fn) => {
      if (!docListeners.has(ev)) return;
      docListeners.set(ev, docListeners.get(ev).filter((f) => f !== fn));
    };

    const cancelledCalls = [];
    const ctx = vm.createContext({
      window: { location: { pathname: '/pages/customer-dashboard.html' } },
      document,
      Fmt: makeFmt(),
      AuthService: { currentUser: () => ({ id: 'u1', role: 'customer', fullName: 'Khách A' }) },
      PetService: { list: async () => [] },
      BookingService: {
        STATUS: { pending: { label: 'Chờ xác nhận', badge: 'badge-warning' }, confirmed: { label: 'Đã xác nhận', badge: 'badge-success' }, cancelled: { label: 'Đã hủy', badge: 'badge-danger' } },
        list: async () => ({ items: [{ id: 'b-1', status: 'pending', serviceName: 'Tắm', petName: 'Milo', providerName: 'Spa A', date: '2026-12-01', time: '09:00' }], meta: { total: 1 } }),
        cancel: async (id, reason) => { cancelledCalls.push({ id, reason }); }
      },
      DashboardService: { customer: async () => ({ petCount: 1, bookings: { total: 1, upcomingCount: 1, next: null }, vaccines: { overdueCount: 0, dueSoonCount: 0, nextDue: null } }) },
      Panel: { load: async (el, fn, render) => { const d = await fn(); render(d); } },
      Toast: { show: () => {} },
      console
    });
    vm.runInContext(transferPanelJs, ctx); // dashboard-customer.js dùng window.BookingTransferPanel (tải trước trong HTML)
    vm.runInContext(customerJs, ctx);
    for (const fn of docListeners.get('DOMContentLoaded') || []) await fn();
    await new Promise((r) => setTimeout(r, 30));

    const bookingListEl = getEl('bookingList');
    // The page's click handler awaits the modal, so do not await dispatch itself: it settles only after the modal closes.
    const triggerCancel = () => {
      bookingListEl.dispatch('click', {
        target: { closest: (sel) => (sel === '[data-cancel-booking]' ? { dataset: { cancelBooking: 'b-1' }, disabled: false } : null) }
      });
      return new Promise((r) => setTimeout(r, 10));
    };

    // 1. Escape closes modal and returns null (no cancel call)
    await triggerCancel();
    let backdrop = (document.body._children || []).slice(-1)[0];
    assert.ok(backdrop && backdrop.className === 'dialog-backdrop', 'cancel modal must be appended to body');
    assert.ok(backdrop.innerHTML.includes('Tắm') && backdrop.innerHTML.includes('cho Milo') && backdrop.innerHTML.includes('09:00'), 'cancel modal must summarise the real booking DTO (serviceName, petName, date, time)');
    for (const fn of [...(docListeners.get('keydown') || [])]) fn({ key: 'Escape', preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(cancelledCalls.length, 0, 'Escape must resolve null without cancelling');

    // 2. Backdrop click closes modal and returns null
    await triggerCancel();
    backdrop = (document.body._children || []).slice(-1)[0];
    backdrop.dispatch('click', { target: backdrop });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(cancelledCalls.length, 0, 'Backdrop click must resolve null without cancelling');

    // 3. Confirm returns trimmed reason
    await triggerCancel();
    backdrop = (document.body._children || []).slice(-1)[0];
    const reasonInput = backdrop.querySelector('#cancelReasonInput');
    reasonInput.value = '  Bận đột xuất  ';
    backdrop.querySelector('[data-modal-confirm]').dispatch('click', {});
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(cancelledCalls.length, 1);
    assert.equal(cancelledCalls[0].reason, 'Bận đột xuất');
  });
});
