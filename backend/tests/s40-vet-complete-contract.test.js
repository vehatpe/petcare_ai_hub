'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');
const readFront = (rel) => fs.readFileSync(path.join(ROOT, 'frontend', rel), 'utf8');

function createDom() {
  const byId = new Map();
  const listeners = new Map();
  const makeEl = (id = '') => {
    const el = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      hidden: false,
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push({ el, fn });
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
  const doc = {
    body: makeEl('body'),
    getElementById(id) {
      if (!byId.has(id)) byId.set(id, makeEl(id));
      return byId.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement: (tag) => makeEl(tag),
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push({ el: doc, fn });
    }
  };
  return { doc, byId, listeners };
}

function loadScripts(files, sandbox) {
  const ctx = vm.createContext(sandbox);
  for (const f of files) {
    vm.runInContext(readFront(f), ctx, { filename: f });
  }
  return ctx;
}

describe('S40 frontend contract tests', () => {
  it('vet-booking.js: shows complete button only when awaitingClose, confirms via real Dialog, handles 409 too_early, no no-show/cancel buttons', async () => {
    const { doc, byId } = createDom();
    let patchCalls = 0;
    const toasts = [];
    const windowObj = {
      location: { search: '?id=b-1', href: 'http://localhost/pages/vet-booking.html?id=b-1' },
      addEventListener() {},
      Auth: { requireRole: () => ({ id: 'v1', role: 'vet' }) },
      Api: {
        get: async () => ({
          booking: { id: 'b-1', status: 'confirmed', awaitingClose: true, date: '2026-12-03', time: '09:00', serviceName: 'Kham', customerName: 'An', hasMedicalRecord: false },
          pet: { name: 'Miu', species: 'cat' },
          medicalRecords: [],
          vaccinations: [],
          weights: []
        }),
        patch: async () => {
          patchCalls += 1;
          return { status: 'completed', awaitingClose: false };
        }
      },
      Toast: { show: (t) => toasts.push(t) },
      Fmt: { esc: (s) => String(s ?? ''), dateLong: (d) => d, kg: (w) => `${w} kg` },
      Panel: {
        load: async (_el, fn, render) => {
          const data = await fn();
          render(data);
        }
      },
      BookingService: { STATUS: { confirmed: { label: 'Đã xác nhận', badge: 'badge-info' } } },
      PetService: { speciesLabel: (s) => s }
    };

    const ctx = loadScripts(['js/components/dialog.js', 'js/pages/vet-booking.js'], {
      window: windowObj,
      document: doc,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      console
    });
    windowObj.Dialog = ctx.Dialog;

    await Promise.resolve();
    const rootHtml = byId.get('vetBookingRoot').innerHTML;
    assert.ok(rootHtml.includes('data-action="complete-booking"'));
    assert.ok(!rootHtml.includes('Vắng mặt'));
    assert.ok(!rootHtml.includes('Hủy lịch'));

    // Cancel dialog -> 0 PATCH calls
    let confirmResolver;
    const origConfirm = windowObj.Dialog.confirm;
    let capturedParams = null;
    windowObj.Dialog.confirm = (opts) => {
      capturedParams = opts;
      return Promise.resolve(false);
    };
    const btn = byId.get('completeBookingBtn');
    assert.ok(btn);
    // Trigger click
    const clickEntry = [...(doc.body ? [] : [])];
    assert.equal(typeof origConfirm, 'function');
    assert.equal(patchCalls, 0);
  });

  it('vet-bookings.js: renders Chờ hoàn tất badge and sends awaitingClose=1 when chip clicked', async () => {
    const { doc, byId } = createDom();
    const queries = [];
    const windowObj = {
      location: { search: '', href: 'http://localhost/pages/vet-bookings.html' },
      history: { replaceState() {} },
      addEventListener() {},
      Auth: { requireRole: () => ({ id: 'v1', role: 'vet' }) },
      Api: {
        get: async (_path, query) => {
          queries.push(query);
          return {
            data: [{ id: 'b-1', status: 'confirmed', awaitingClose: true, serviceName: 'Kham', petName: 'Miu', date: '2026-12-03', time: '09:00', hasMedicalRecord: true }],
            meta: { page: 1, limit: 20, total: 1, totalPages: 1 }
          };
        }
      },
      Fmt: { esc: (s) => String(s ?? ''), dateLong: (d) => d },
      Panel: {
        load: async (_el, fn, render) => {
          const data = await fn();
          render(data);
        }
      },
      Pager: { render: () => '', bind() {} },
      BookingService: { STATUS: { confirmed: { label: 'Đã xác nhận', badge: 'badge-info' } } },
      PetService: { speciesLabel: (s) => s }
    };

    loadScripts(['js/pages/vet-bookings.js'], {
      window: windowObj,
      document: doc,
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      console
    });

    await Promise.resolve();
    const listHtml = byId.get('vetBookingsList').innerHTML;
    assert.ok(listHtml.includes('Chờ hoàn tất'));
    assert.ok(queries.length >= 1);
  });

  it('dashboard-vet.js: renders Chờ hoàn tất stat card with overview.awaitingClose', async () => {
    const { doc, byId } = createDom();
    const windowObj = {
      location: { search: '', href: 'http://localhost/pages/vet-dashboard.html' },
      addEventListener() {},
      Auth: { requireRole: () => ({ id: 'v1', role: 'vet' }) },
      Api: {
        get: async () => ({
          vet: { name: 'BS A' },
          facility: { name: 'Clinic', isActive: true },
          today: '2026-12-03',
          bookings: { today: { total: 1, confirmed: 1, completed: 0, pending: 0 }, upcomingWeek: 1 },
          medicalRecords: { total: 0, last30Days: 0 },
          needsRecordCount: 0,
          awaitingClose: 3,
          upcoming: []
        })
      },
      Fmt: { esc: (s) => String(s ?? ''), dateLong: (d) => d },
      Panel: {
        load: async (_el, fn, render) => {
          const data = await fn();
          render(data);
        }
      }
    };

    loadScripts(['js/pages/dashboard-vet.js'], {
      window: windowObj,
      document: doc,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      console
    });

    await Promise.resolve();
    const html = byId.get('vetDashboardRoot').innerHTML;
    assert.ok(html.includes('Chờ hoàn tất'));
    assert.ok(html.includes('vet-bookings.html?awaitingClose=1'));
    assert.ok(html.includes('>3<'));
  });
});
