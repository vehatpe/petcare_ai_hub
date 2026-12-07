'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CSS_DIR = path.resolve(__dirname, '../../frontend/css');
const style = fs.readFileSync(path.join(CSS_DIR, 'style.css'), 'utf8');
const dash = fs.readFileSync(path.join(CSS_DIR, 'dashboard.css'), 'utf8');

const EXPECTED = [
  ['#E3F6D8', '#3F8F1F', '#1F4D0C'],
  ['#DCEEFB', '#1F6FB5', '#0F3F73'],
  ['#FDEBC8', '#B26A00', '#5C3500'],
  ['#EDE4F8', '#7A4FB8', '#432070'],
  ['#D5F3EF', '#13807A', '#0B4A46'],
  ['#FDE2DC', '#C9503A', '#7A2010']
];

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const read = (name) => {
  const m = new RegExp(`${name}\\s*:\\s*(#[0-9A-Fa-f]{6})`).exec(style);
  assert.ok(m, `thiếu ${name} trong style.css`);
  return m[1].toUpperCase();
};

test('F-8 màu cơ sở: đúng bộ giá trị đã chốt, đọc từ :root của style.css', () => {
  EXPECTED.forEach(([bg, border, text], n) => {
    assert.equal(read(`--fac-${n}-bg`), bg);
    assert.equal(read(`--fac-${n}-border`), border);
    assert.equal(read(`--fac-${n}-text`), text);
  });
});

test('F-8 màu cơ sở: tương phản AA — chữ/nền ≥ 4,5:1 và viền/trắng ≥ 3:1', () => {
  for (let n = 0; n < 6; n += 1) {
    const bg = read(`--fac-${n}-bg`);
    assert.ok(ratio(read(`--fac-${n}-text`), bg) >= 4.5, `bộ ${n}: chữ/nền`);
    assert.ok(ratio(read(`--fac-${n}-border`), '#FFFFFF') >= 3, `bộ ${n}: viền/trắng`);
  }
});

test('F-8 màu cơ sở: lớp fac-theme-0..5 chỉ gán biến trung gian; không hex rời trong khối fac-* của dashboard.css', () => {
  for (let n = 0; n < 6; n += 1) {
    const m = new RegExp(`\\.fac-theme-${n}\\s*\\{([^}]*)\\}`).exec(dash);
    assert.ok(m, `thiếu .fac-theme-${n}`);
    assert.ok(m[1].includes(`--fac-bg: var(--fac-${n}-bg)`) && m[1].includes(`--fac-border: var(--fac-${n}-border)`) && m[1].includes(`--fac-text: var(--fac-${n}-text)`));
  }
  const block = dash.slice(dash.indexOf('Màu theo cơ sở trên lịch'));
  assert.ok(!/#[0-9A-Fa-f]{3,6}\b/.test(block), 'không hex rời');
  assert.ok(!/prefers-color-scheme|data-theme/.test(style + dash), 'dự án không có dark mode');
});
