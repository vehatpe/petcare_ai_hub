'use strict';

/** F6-A Việc 2 — danh mục loại thông báo + con trỏ phân trang (không cần DB). */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  NOTIFICATION_TYPES, DEFINITIONS, TITLE_MAX, BODY_MAX, build, isKnownType, isTestOnlyType, isSafeLinkUrl, clip
} = require('../src/utils/notification-types');
const { encodeCursor, decodeCursor } = require('../src/utils/notification-cursor');

const BOOKING_ID = '3f2a9c1e-6b7d-4e58-9a10-2c4d5e6f7a8b';
const sampleParams = {
  [NOTIFICATION_TYPES.SYSTEM_TEST]: {},
  [NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING]: {
    bookingId: BOOKING_ID, serviceName: 'Khám tổng quát', providerName: 'Phòng khám A', dateText: '15/06/2026', timeText: '09:30'
  }
};

test('NOTIFICATION_TYPES và DEFINITIONS bị đóng băng; mỗi loại đều có định nghĩa', () => {
  assert.ok(Object.isFrozen(NOTIFICATION_TYPES));
  assert.ok(Object.isFrozen(DEFINITIONS));
  for (const type of Object.values(NOTIFICATION_TYPES)) {
    assert.ok(isKnownType(type), `thiếu định nghĩa cho ${type}`);
    assert.ok(Array.isArray(DEFINITIONS[type].allowed));
    assert.ok(type.length <= 50, 'Type phải vừa VARCHAR(50)');
  }
});

test('giai đoạn A chỉ có 2 loại thử và cả hai đều là testOnly', () => {
  assert.deepEqual(Object.values(NOTIFICATION_TYPES).sort(), ['system.test', 'system.test_booking']);
  for (const type of Object.values(NOTIFICATION_TYPES)) assert.equal(isTestOnlyType(type), true);
});

test('mọi loại build ra chuỗi không rỗng, không chứa undefined/null, linkUrl hợp lệ', () => {
  for (const type of Object.values(NOTIFICATION_TYPES)) {
    const out = build(type, sampleParams[type]);
    for (const key of ['title', 'body']) {
      assert.equal(typeof out[key], 'string', `${type}.${key}`);
      assert.ok(out[key].length > 0, `${type}.${key} rỗng`);
      assert.ok(!/undefined|null|NaN|\[object/.test(out[key]), `${type}.${key} chứa giá trị rác: ${out[key]}`);
    }
    assert.ok(out.title.length <= TITLE_MAX);
    assert.ok(out.body.length <= BODY_MAX);
    if (out.linkUrl !== null) assert.ok(isSafeLinkUrl(out.linkUrl), `${type}: linkUrl không hợp lệ ${out.linkUrl}`);
    if (out.entityId !== null) assert.ok(out.entityId.length <= 50);
    if (out.entityType !== null) assert.ok(out.entityType.length <= 30);
  }
});

test('system.test_booking dựng liên kết nội bộ và thực thể lịch hẹn', () => {
  const out = build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING]);
  assert.equal(out.linkUrl, `customer-dashboard.html?booking=${BOOKING_ID}`);
  assert.equal(out.entityType, 'booking');
  assert.equal(out.entityId, BOOKING_ID);
  assert.match(out.title, /Khám tổng quát/);
});

test('loại lạ bị từ chối', () => {
  assert.throws(() => build('khong.ton.tai', {}), /unknown_type/);
  assert.throws(() => build('constructor', {}), /unknown_type/);
  assert.throws(() => build('__proto__', {}), /unknown_type/);
  assert.equal(isKnownType('toString'), false);
});

test('params chỉ nhận khóa được khai báo: ghi chú, bình luận, SĐT, email, nội dung chat bị từ chối', () => {
  const ok = sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING];
  for (const forbidden of ['note', 'notes', 'comment', 'phone', 'email', 'content', 'message', 'reason', 'healthNotes', 'question']) {
    assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, [forbidden]: 'x' }), new RegExp(`param_not_allowed:${forbidden}`));
  }
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST, { note: 'x' }), /param_not_allowed:note/);
});

test('giá trị params sai định dạng bị từ chối thay vì hiện chuỗi rác', () => {
  const ok = sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING];
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, bookingId: undefined }), /invalid_param:bookingId/);
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, bookingId: 'a b' }), /invalid_param:bookingId/);
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, bookingId: '../../x' }), /invalid_param:bookingId/);
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, serviceName: '   ' }), /invalid_param:serviceName/);
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, providerName: null }), /invalid_param:providerName/);
  assert.throws(() => build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, dateText: '<script>' }), /invalid_param:dateText/);
});

test('tên dịch vụ được làm sạch ký tự điều khiển và cắt độ dài; Title ≤ 200, Body ≤ 500', () => {
  const ok = sampleParams[NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING];
  const out = build(NOTIFICATION_TYPES.SYSTEM_TEST_BOOKING, { ...ok, serviceName: `A\n\tB${'x'.repeat(500)}` });
  assert.ok(!/[\n\t]/.test(out.title));
  assert.ok(out.title.length <= TITLE_MAX);
  assert.ok(out.body.length <= BODY_MAX);
});

test('clip không để lại nửa cặp surrogate', () => {
  const s = `${'a'.repeat(9)}😀`; // 😀 = 2 đơn vị UTF-16, đơn vị thứ 10 là high surrogate nếu cắt ở 10
  const cut = clip(s, 10);
  assert.equal(cut, 'a'.repeat(9));
  assert.equal(clip('abc', 10), 'abc');
});

test('isSafeLinkUrl: chỉ nhận đường dẫn nội bộ', () => {
  for (const good of ['/pages/booking.html', 'booking.html?id=1', 'customer-dashboard.html?booking=3f2a#top', '/ai-assistant.html?session=abc-123']) {
    assert.equal(isSafeLinkUrl(good), true, good);
  }
  for (const bad of [
    '', null, undefined, 42, 'http://evil.com', 'https://evil.com/x.html', '//evil.com', '//evil.com/x.html', 'javascript:alert(1)',
    'data:text/html,x', 'a\\b.html', '/a b', '/a"b', "/a'b", '/a<b', 'plain-text-no-slash', 'x.html\n', `/${'a'.repeat(300)}`, 'ftp://x.html'
  ]) {
    assert.equal(isSafeLinkUrl(bad), false, String(bad));
  }
});

test('danh mục không thể bị thêm hoặc sửa loại từ bên ngoài lúc chạy', () => {
  'use strict';
  assert.throws(() => { DEFINITIONS['test.unsafe_link'] = {}; }, TypeError);
  assert.throws(() => { NOTIFICATION_TYPES.EVIL = 'evil'; }, TypeError);
  assert.throws(() => { DEFINITIONS[NOTIFICATION_TYPES.SYSTEM_TEST].testOnly = false; }, TypeError);
  assert.throws(() => { DEFINITIONS[NOTIFICATION_TYPES.SYSTEM_TEST].allowed.push('note'); }, TypeError);
});

test('con trỏ phân trang: mã hóa/giải mã khứ hồi và từ chối dữ liệu sai', () => {
  const cur = { at: '2026-06-10T03:00:00.000Z', id: '3f2a9c1e-6b7d-4e58-9a10-2c4d5e6f7a8b' };
  const enc = encodeCursor(cur);
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(enc), cur);
  assert.deepEqual(decodeCursor(encodeCursor({ at: cur.at, id: cur.id.toUpperCase() })), cur);
  for (const bad of [undefined, '', 'abc', '!!!', 'a'.repeat(200), Buffer.from('x|y').toString('base64url'),
    Buffer.from(`2026-13-45T99:99:99.000Z|${cur.id}`).toString('base64url'),
    Buffer.from(`${cur.at}|not-a-guid`).toString('base64url'),
    Buffer.from(`${cur.at}|${cur.id}|extra`).toString('base64url'),
    Buffer.from(`2026-06-10|${cur.id}`).toString('base64url')]) {
    assert.equal(decodeCursor(bad), null, String(bad));
  }
});
