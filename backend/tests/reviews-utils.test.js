'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { maskReviewerName, isWithinReviewWindow } = require('../src/utils/reviews');
const { todayInTz } = require('../src/utils/time');

test('maskReviewerName handles empty, single word, multi-word, spaces, and Unicode', () => {
  assert.equal(maskReviewerName(''), 'Ẩn danh');
  assert.equal(maskReviewerName('   '), 'Ẩn danh');
  assert.equal(maskReviewerName(null), 'Ẩn danh');
  assert.equal(maskReviewerName(undefined), 'Ẩn danh');

  assert.equal(maskReviewerName('An'), 'An');
  assert.equal(maskReviewerName('  Đức  '), 'Đức');

  assert.equal(maskReviewerName('Nguyễn Văn An'), 'Nguyễn A.');
  assert.equal(maskReviewerName('  Trần   Thị   Ánh  '), 'Trần Á.');
  assert.equal(maskReviewerName('Lê Đạt'), 'Lê Đ.');
  assert.equal(maskReviewerName('Hoàng Ương'), 'Hoàng Ư.');
});

test('isWithinReviewWindow checks 30-day boundary inclusive and 31st day exclusive', () => {
  assert.equal(isWithinReviewWindow('2026-11-01', '2026-11-01', 30), true);
  assert.equal(isWithinReviewWindow('2026-11-01', '2026-12-01', 30), true);
  assert.equal(isWithinReviewWindow('2026-11-01', '2026-12-02', 30), false);
  assert.equal(isWithinReviewWindow('invalid', '2026-12-01', 30), false);
  assert.equal(isWithinReviewWindow('2026-11-01', 'invalid', 30), false);
});

test('isWithinReviewWindow respects timezone date rollover', () => {
  // 2026-12-01T17:30:00Z -> 2026-12-02 00:30 ở Asia/Ho_Chi_Minh (ngày 31) nhưng 2026-12-01 ở UTC (ngày 30)
  const instant = new Date('2026-12-01T17:30:00Z');
  const vnToday = todayInTz(instant, 'Asia/Ho_Chi_Minh');
  const utcToday = todayInTz(instant, 'UTC');
  assert.equal(vnToday, '2026-12-02');
  assert.equal(utcToday, '2026-12-01');
  assert.equal(isWithinReviewWindow('2026-11-01', utcToday, 30), true);
  assert.equal(isWithinReviewWindow('2026-11-01', vnToday, 30), false);
});
