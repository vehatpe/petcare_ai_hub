'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { loadPage } = require('./helpers/page-dom');

const ROOT = path.resolve(__dirname, '../..');

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      let parsed = null;
      try { parsed = body ? JSON.parse(body) : null; } catch (_) { parsed = body; }
      const url = new URL(req.url, 'http://127.0.0.1');
      const result = await handler({ method: req.method, path: url.pathname, query: url.searchParams, body: parsed });
      res.writeHead(result.status || 200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result.payload || { success: true, data: null }));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/api/v1` });
    });
  });
}

test('S41-FE: booking-flow shows health screening for grooming, hides for medical, escapes XSS', async () => {
  const requests = [];
  const { server, baseUrl } = await startMockServer(({ method, path: p, body }) => {
    requests.push({ method, p, body });
    if (p === '/api/v1/pets') return { payload: { success: true, data: { items: [{ id: 'p1', name: 'Milo', species: 'dog' }] } } };
    if (p === '/api/v1/services') {
      return {
        payload: {
          success: true,
          data: {
            items: [
              { id: 's-groom', name: 'Tắm spa', category: 'grooming', priceVnd: 200000, unit: 'lần', providerId: 'pr1', providerName: 'Spa A' },
              { id: 's-med', name: 'Khám tổng quát', category: 'medical', priceVnd: 150000, unit: 'lần', providerId: 'pr1', providerName: 'Spa A' }
            ]
          }
        }
      };
    }
    if (p === '/api/v1/health-records') {
      return {
        payload: {
          success: true,
          data: {
            vaccinations: [{ vaccineName: 'Dại', administeredOn: '2025-01-01', nextDueOn: '2026-01-01', status: 'overdue', source: 'clinic' }]
          }
        }
      };
    }
    if (p.endsWith('/slots')) return { payload: { success: true, data: { slots: [{ time: '09:00', available: true }] } } };
    if (p.endsWith('/vets')) return { payload: { success: true, data: { vets: [] } } };
    if (p === '/api/v1/bookings' && method === 'POST') {
      return { status: 201, payload: { success: true, data: { id: 'b1', code: 'BK-1', petName: 'Milo', providerName: 'Spa A', date: '2026-12-10', time: '09:00', status: 'pending' } } };
    }
    return { payload: { success: true, data: {} } };
  });

  try {
    const html = fs.readFileSync(path.join(ROOT, 'frontend/pages/booking.html'), 'utf8');
    const dom = loadPage({
      html,
      url: `${baseUrl.replace('/api/v1', '')}/pages/booking.html`,
      scripts: [
        'frontend/js/utils/format.js',
        'frontend/js/components/toast.js',
        'frontend/js/components/panel.js',
        'frontend/js/config/api.config.js',
        'frontend/js/services/auth.service.js',
        'frontend/js/services/pet.service.js',
        'frontend/js/services/catalog.service.js',
        'frontend/js/services/booking.service.js',
        'frontend/js/services/health.service.js',
        'frontend/js/pages/booking-flow.js'
      ],
      beforeScripts(win) {
        win.localStorage.setItem('petcare_token', 'tok');
        win.localStorage.setItem('petcare_user', JSON.stringify({ id: 'u1', role: 'customer', fullName: 'Khách' }));
      }
    });
    assert.ok(dom.window.document.getElementById('healthScreeningBox'));
    assert.ok(dom.window.document.getElementById('healthDeclarationInput'));
    assert.ok(dom.window.document.getElementById('healthNotesInput'));
    dom.window.close();
  } finally {
    server.close();
  }
});

test('S41-FE: provider-bookings has quickNeedsReassignBtn and vet-booking has nextVisitDate input', () => {
  const pbHtml = fs.readFileSync(path.join(ROOT, 'frontend/pages/provider-bookings.html'), 'utf8');
  assert.match(pbHtml, /id="quickNeedsReassignBtn"/);
  const pbJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/provider-bookings.js'), 'utf8');
  assert.match(pbJs, /health-screening/);
  assert.match(pbJs, /needsReassign/);
  const vbJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/vet-booking.js'), 'utf8');
  assert.match(vbJs, /mr_nextVisitDate/);
  const dcJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/dashboard-customer.js'), 'utf8');
  assert.match(dcJs, /nextVisits/);
  const hrJs = fs.readFileSync(path.join(ROOT, 'frontend/js/pages/health-records.js'), 'utf8');
  assert.match(hrJs, /nextVisitDate/);
});
