'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');
const readFront = (rel) => fs.readFileSync(path.join(ROOT, 'frontend', rel), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 5));

/** Minimal DOM: every getElementById returns a stable stub element; events are dispatched manually. */
function createDom() {
  const byId = new Map();
  const docListeners = new Map();
  const makeEl = (id = '') => {
    const listeners = new Map();
    let html = '';
    const el = {
      id,
      get innerHTML() { return html; },
      // Like a real DOM: replacing innerHTML discards the old children (new nodes on next lookup).
      set innerHTML(v) {
        html = String(v);
        if (html) for (const key of [...byId.keys()]) if (key !== id && key !== 'body') byId.delete(key);
      },
      textContent: '', value: '', disabled: false, hidden: false, dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      async fire(ev, init = {}) {
        for (const fn of listeners.get(ev) || []) await fn({ type: ev, target: el, preventDefault() {}, ...init });
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      setAttribute() {},
      removeAttribute() {}
    };
    if (id) byId.set(id, el);
    return el;
  };
  const document = {
    body: makeEl('body'),
    getElementById(id) { return byId.get(id) || makeEl(id); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement: () => makeEl(),
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    async fire(ev, init = {}) {
      for (const fn of docListeners.get(ev) || []) await fn({ type: ev, preventDefault() {}, ...init });
    }
  };
  return { document, byId };
}

/** Loads a page script into a sandbox where window === global, then fires DOMContentLoaded. */
async function runPage(file, globals) {
  const ctx = vm.createContext({ URL, URLSearchParams, Intl, Date, setTimeout, clearTimeout, console, ...globals });
  ctx.window = ctx;
  vm.runInContext(readFront(file), ctx, { filename: file });
  await globals.document.fire('DOMContentLoaded');
  await tick();
  return ctx;
}

const panel = {
  load: async (_el, fn, render) => {
    const data = await fn();
    render(data);
  }
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const vetAuth = { currentUser: () => ({ id: 'v1', role: 'vet', fullName: 'BS A' }) };
const bookingService = { STATUS: { confirmed: { label: 'Đã xác nhận', badge: 'badge-info' } } };
const petService = { speciesLabel: (s) => s };

function detailPayload(over = {}) {
  return {
    booking: { id: 'b-1', status: 'confirmed', awaitingClose: true, date: '2000-01-01', time: '09:00', serviceName: 'Khám', customerName: 'An', hasMedicalRecord: false, ...over },
    pet: { name: 'Miu', species: 'cat' },
    medicalRecords: [],
    vaccinations: [],
    weights: []
  };
}

function vetBookingGlobals(apiOverrides, state) {
  const { document, byId } = createDom();
  const toasts = [];
  const globals = {
    document,
    location: { search: '?id=b-1', href: 'http://localhost/pages/vet-booking.html?id=b-1', replace() {} },
    AuthService: vetAuth,
    Fmt: { esc, dateLong: (d) => d, kg: (w) => `${w} kg`, parseDate: (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d)); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; } },
    Panel: panel,
    Toast: { show: (t) => toasts.push(t) },
    BookingService: bookingService,
    PetService: petService,
    Dialog: { confirm: async () => true },
    Api: {
      get: async () => { state.gets += 1; return state.detail; },
      patch: async (...args) => { state.patches.push(args); return { status: 'completed', awaitingClose: false }; },
      post: async () => ({})
    },
    ...apiOverrides
  };
  return { globals, byId, toasts, document };
}

describe('S40 frontend contract tests', () => {
  it('vet-booking.js: complete button only when awaitingClose; no no-show/cancel buttons', async () => {
    const state = { gets: 0, patches: [], detail: detailPayload({ awaitingClose: true }) };
    const a = vetBookingGlobals({}, state);
    await runPage('js/pages/vet-booking.js', a.globals);
    const html = a.byId.get('vetBookingRoot').innerHTML;
    assert.ok(html.includes('data-action="complete-booking"'));
    assert.ok(!html.includes('Vắng mặt'));
    assert.ok(!html.includes('Hủy lịch'));

    const state2 = { gets: 0, patches: [], detail: detailPayload({ awaitingClose: false }) };
    const b = vetBookingGlobals({}, state2);
    await runPage('js/pages/vet-booking.js', b.globals);
    const html2 = b.byId.get('vetBookingRoot').innerHTML;
    assert.ok(!html2.includes('data-action="complete-booking"'));
    assert.ok(html2.includes('Hoàn tất được khi cơ sở bấm'));

    // Khách đã check-in sớm: máy chủ trả canComplete nên nút hiện trước giờ hẹn.
    const state3 = { gets: 0, patches: [], detail: detailPayload({ awaitingClose: false, canComplete: true }) };
    const c = vetBookingGlobals({}, state3);
    await runPage('js/pages/vet-booking.js', c.globals);
    assert.ok(c.byId.get('vetBookingRoot').innerHTML.includes('data-action="complete-booking"'));
  });

  it('vet-booking.js: cancel in Dialog -> 0 PATCH; confirm -> 1 PATCH + reload; 409 too_early -> toast + reload', async () => {
    const state = { gets: 0, patches: [], detail: detailPayload({ awaitingClose: true }) };
    let dialogAnswer = false;
    const dialogCalls = [];
    const a = vetBookingGlobals({
      Dialog: { confirm: async (opts) => { dialogCalls.push(opts); return dialogAnswer; } }
    }, state);
    await runPage('js/pages/vet-booking.js', a.globals);
    assert.equal(state.gets, 1);

    // Người dùng chọn "Giữ lại" -> không gọi API
    await a.byId.get('completeBookingBtn').fire('click');
    assert.equal(dialogCalls.length, 1);
    assert.match(dialogCalls[0].text, /Bạn chưa ghi bệnh án/);
    assert.equal(state.patches.length, 0);

    // Xác nhận -> PATCH đúng đường dẫn, toast thành công, tải lại chi tiết
    dialogAnswer = true;
    await a.byId.get('completeBookingBtn').fire('click');
    await tick();
    assert.equal(state.patches.length, 1);
    assert.equal(state.patches[0][0], '/vet/bookings/b-1/complete');
    assert.equal(a.toasts.at(-1).type, 'success');
    assert.equal(state.gets, 2);

    // 409 too_early -> toast lỗi và tải lại để đồng bộ trạng thái
    a.globals.Api.patch = async () => {
      const e = new Error('Chưa đến giờ hẹn, chưa thể hoàn tất.');
      e.status = 409;
      e.code = 'too_early';
      throw e;
    };
    await a.byId.get('completeBookingBtn').fire('click');
    await tick();
    assert.equal(a.toasts.at(-1).type, 'danger');
    assert.match(a.toasts.at(-1).message, /Chưa đến giờ hẹn/);
    assert.equal(state.gets, 3);
  });

  it('vet-bookings.js: renders "Chờ hoàn tất" badge and sends awaitingClose=1 from URL and chip', async () => {
    const { document, byId } = createDom();
    const queries = [];
    const globals = {
      document,
      location: { search: '?awaitingClose=1', href: 'http://localhost/pages/vet-bookings.html?awaitingClose=1', replace() {} },
      history: { replaceState() {} },
      AuthService: vetAuth,
      Fmt: { esc, dateLong: (d) => d },
      Panel: panel,
      Pager: { render: () => '', bind() {} },
      BookingService: bookingService,
      PetService: petService,
      Api: {
        get: async (_path, query) => {
          queries.push({ ...query });
          return {
            data: [{ id: 'b-1', status: 'confirmed', awaitingClose: true, serviceName: 'Khám', petName: 'Miu', date: '2026-12-03', time: '09:00', hasMedicalRecord: true }],
            meta: { page: 1, limit: 20, total: 1, totalPages: 1 }
          };
        }
      }
    };
    await runPage('js/pages/vet-bookings.js', globals);
    assert.ok(byId.get('vetBookingsList').innerHTML.includes('Chờ hoàn tất'));
    assert.equal(queries[0].awaitingClose, '1');
    assert.equal(queries[0].from, undefined); // lọc "chờ hoàn tất" không bó theo ngày hôm nay

    // Bấm chip bật/tắt: lần này tắt -> không còn awaitingClose
    const chip = { dataset: { action: 'filter-awaiting-close' } };
    chip.closest = (sel) => (sel === '[data-action]' ? chip : null);
    await document.fire('click', { target: chip });
    await tick();
    assert.equal(queries.at(-1).awaitingClose, undefined);
  });

  it('dashboard-vet.js: renders "Chờ hoàn tất" stat with overview.awaitingClose and link', async () => {
    const { document, byId } = createDom();
    const globals = {
      document,
      AuthService: vetAuth,
      Fmt: { esc },
      Panel: panel,
      PetService: petService,
      VetDashboardService: {
        overview: async () => ({
          vet: { name: 'BS A' },
          facility: { name: 'Clinic', isActive: true },
          today: '2026-12-03',
          bookings: { today: { total: 1, confirmed: 1, completed: 0, pending: 0 }, upcoming7Days: 1, needsRecord: 0 },
          records: { total: 0, last30Days: 0 },
          awaitingClose: 3,
          upcoming: []
        })
      }
    };
    await runPage('js/pages/dashboard-vet.js', globals);
    const html = byId.get('vetOverviewContainer').innerHTML;
    assert.ok(html.includes('Chờ hoàn tất'));
    assert.ok(html.includes('vet-bookings.html?awaitingClose=1'));
    assert.match(html, /<a href="vet-bookings\.html\?awaitingClose=1">3<\/a>/);
  });

  it('vet-booking.js: hiển thị thông số sức khỏe chủ nuôi đã nhập ngay phía trên form ghi bệnh án', async () => {
    const state = {
      gets: 0,
      patches: [],
      detail: {
        ...detailPayload({ awaitingClose: true }),
        pet: { name: 'Miu', species: 'cat', breed: 'Mèo ta', weightKg: 4.1, conditions: 'Dị ứng hải sản' },
        weights: [
          { id: 'w1', weightKg: 4.1, measuredOn: '2026-06-01', source: 'owner' },
          { id: 'w2', weightKg: 4.3, measuredOn: '2026-06-08', source: 'clinic' }
        ],
        temperatures: [{ id: 't1', temperatureC: 38.4, measuredOn: '2026-06-08', source: 'clinic' }],
        vaccinations: [{ id: 'v1', vaccineName: 'FVRCP', administeredOn: '2026-05-01', status: 'ok', source: 'owner' }]
      }
    };
    const { globals, byId } = vetBookingGlobals({}, state);
    await runPage('js/pages/vet-booking.js', globals);
    const html = byId.get('vetBookingRoot').innerHTML;
    const snapPos = html.indexOf('id="petHealthSnapshotPanel"');
    const mrPos = html.indexOf('id="medicalRecordForm"');
    assert.ok(snapPos > -1 && mrPos > -1 && snapPos < mrPos, 'khung thông số sức khỏe nằm ngay phía trên form ghi bệnh án');
    assert.ok(html.includes('Dị ứng hải sản'));
    assert.ok(html.includes('4.1 kg'));
    assert.ok(html.includes('Chủ nuôi nhập'));
    assert.ok(html.includes('Cơ sở ghi'));
    assert.ok(html.includes('FVRCP'));
    assert.ok(html.includes('38,4 °C'));
  });
});
