'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const CSS_DIR = path.join(ROOT, 'frontend/css');
const TARGET_JS = [
  'frontend/js/pages/vet-bookings.js',
  'frontend/js/pages/vet-booking.js',
  'frontend/js/pages/provider-bookings.js',
  'frontend/js/pages/provider-schedule.js',
  'frontend/js/pages/vet-schedule.js',
  'frontend/js/pages/vet-facilities.js',
  'frontend/js/pages/provider-vet-links.js',
  'frontend/js/pages/booking-flow.js',
  'frontend/js/components/rating.js',
  'frontend/js/pages/dashboard-customer.js',
  'frontend/js/pages/booking-transfer-panel.js',
  'frontend/js/pages/providers.js',
  'frontend/js/pages/services.js',
  'frontend/js/pages/provider-reviews.js'
];

function loadAllCss() {
  const files = fs.readdirSync(CSS_DIR).filter((f) => f.endsWith('.css'));
  return files.map((f) => fs.readFileSync(path.join(CSS_DIR, f), 'utf8')).join('\n');
}

function extractStaticClasses(jsSource) {
  const classes = new Set();
  const attrRe = /class="([^"]+)"/g;
  let m;
  while ((m = attrRe.exec(jsSource)) !== null) {
    const cleaned = m[1].replace(/\$\{[^}]+\}/g, ' ');
    for (const token of cleaned.split(/\s+/)) {
      if (!token) continue;
      if (token.startsWith('js-') || token.startsWith('data-')) continue;
      if (token === 'pet-pick' || token === 'service-pick') continue;
      classes.add(token);
    }
  }
  return [...classes];
}

test('S36.1 static CSS check: all classes used in vet-bookings, vet-booking, provider-bookings exist in CSS', () => {
  const css = loadAllCss();
  const missing = [];
  for (const rel of TARGET_JS) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const cls of extractStaticClasses(src)) {
      const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`);
      if (!re.test(css)) {
        missing.push(`${rel}: .${cls}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Undefined CSS classes found:\n${missing.join('\n')}`);
});
