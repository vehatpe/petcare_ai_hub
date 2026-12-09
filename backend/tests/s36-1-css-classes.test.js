'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findUndefinedClasses, findInlineStyles } = require('./helpers/css-scan');

/**
 * Lớp dùng trong JS/HTML mà không có selector trong CSS — chỉ các hook JS/kiểm thử dưới đây được miễn.
 * (C-CSS: quét TOÀN BỘ frontend/js/**\/*.js và frontend/**\/*.html; trước đây chỉ quét 14 tệp JS.)
 */
const CLASS_EXCEPTIONS = new Map([
  ['is-invalid', 'trạng thái lỗi do JS gắn/gỡ và chọn bằng querySelectorAll; kiểu hiển thị lấy từ [aria-invalid="true"]'],
  ['has-photo', 'cờ trạng thái avatar có ảnh (header.js gỡ khi ảnh lỗi); account-page.contract.test.js kiểm cờ này'],
  ['btn-link', 'dấu hiệu nút Đăng xuất trong chân trang; kiểu do `.footer-links button` quyết định'],
  ['ai-conv-item-wrap', 'hook JS: ai-assistant.js chọn bằng querySelector; s27-chat-history-contract.test.js kiểm'],
  ['ai-conv-load-more', 'hook JS: ai-assistant.js chọn bằng querySelector; s27-chat-history-contract.test.js kiểm'],
  ['ai-load-older-btn', 'hook JS: ai-assistant.js chọn bằng querySelector; s27-chat-history-contract.test.js kiểm'],
  ['license-doc-box', 'khối giấy phép (provider-profile.js); license-doc/s25 tests dựa vào cấu trúc này'],
  ['license-doc-head', 'như license-doc-box'],
  ['license-doc-title', 'như license-doc-box'],
  ['license-doc-status', 'như license-doc-box'],
  ['license-doc-note', 'như license-doc-box'],
  ['license-doc-actions', 'như license-doc-box'],
  ['license-doc-present', 'như license-doc-box'],
  ['license-doc-empty', 'như license-doc-box']
]);

test('C-CSS: mọi lớp dùng trong frontend/js/**/*.js và frontend/**/*.html đều được định nghĩa trong CSS (trừ ngoại lệ có lý do)', () => {
  const missing = findUndefinedClasses(new Set(CLASS_EXCEPTIONS.keys()));
  assert.deepEqual(missing, [], `Undefined CSS classes found:\n${missing.join('\n')}`);
});

test('C-CSS: ngoại lệ không bị lỗi thời (mỗi lớp miễn vẫn còn được dùng trong mã)', () => {
  const stillUndefinedWithoutException = new Set(
    findUndefinedClasses(new Set()).map((entry) => entry.split(': .')[1])
  );
  for (const cls of CLASS_EXCEPTIONS.keys()) {
    assert.ok(stillUndefinedWithoutException.has(cls), `ngoại lệ thừa: .${cls} đã được định nghĩa hoặc không còn dùng, hãy xóa khỏi danh sách`);
  }
});

test('C-CSS: không còn style="..." trong frontend/**/*.html và chuỗi template của frontend/js/** (không ngoại lệ)', () => {
  const hits = findInlineStyles();
  assert.deepEqual(hits, [], `Còn thuộc tính style: \n${hits.join('\n')}`);
});
