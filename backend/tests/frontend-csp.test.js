'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyFrontendCsp } = require('../scripts/check-frontend-csp');

test('Frontend CSP compliance check', () => {
  const { ok, issues } = verifyFrontendCsp();
  assert.equal(ok, true, `CSP issues found:\n${issues.join('\n')}`);
});

// R5: bộ kiểm quét MỌI trang và phát hiện style nội tuyến (để chặn tái phát khi bỏ 'unsafe-inline' khỏi style-src).
const fs = require('node:fs');
const path = require('node:path');
const { listHtmlFiles, STYLE_ATTR_IN_TAG, STYLE_ATTR_IN_STRING } = require('../scripts/check-frontend-csp');

test('R5: danh sách trang quét = mọi *.html của frontend (không sót trang mới)', () => {
  const frontend = path.resolve(__dirname, '../../frontend');
  const expected = ['index.html', ...fs.readdirSync(path.join(frontend, 'pages')).filter((f) => f.endsWith('.html')).map((f) => `pages/${f}`)].sort();
  assert.deepEqual([...listHtmlFiles()].sort(), expected);
  assert.ok(expected.length >= 30);
});

test('R5: regex style nội tuyến bắt đúng ca vi phạm, bỏ qua CSSOM và từ "style" thông thường', () => {
  const bad = [
    '<div style="width:10px">',
    "<p class='a' style='color:red'>",
    '<div\n  class="x"\n  style="margin:0">',
    'return `<span class="b" style="--x:${n}%"></span>`;'
  ];
  for (const sample of bad) assert.ok(STYLE_ATTR_IN_TAG.test(sample), `phải bắt: ${sample}`);
  assert.ok(STYLE_ATTR_IN_STRING.test('html += \' style="width:1px"\';'));
  const good = [
    'el.style.width = pct + "%";',
    "bar.style.setProperty('--ring-offset', v);",
    '<div class="progress-bar">',
    'const lifestyle = 1; // style guide',
    '<link rel="stylesheet" href="../css/style.css">'
  ];
  for (const sample of good) {
    assert.ok(!STYLE_ATTR_IN_TAG.test(sample), `không được bắt: ${sample}`);
    assert.ok(!STYLE_ATTR_IN_STRING.test(sample), `không được bắt: ${sample}`);
  }
});
