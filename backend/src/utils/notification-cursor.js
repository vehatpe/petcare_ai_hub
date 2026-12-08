'use strict';
/**
 * Con trỏ phân trang keyset cho thông báo: base64url("<createdAtISO>|<notificationId>").
 * Chỉ là con trỏ vị trí, KHÔNG chứa dữ liệu nhạy cảm; vẫn được kiểm tra chặt khi giải mã.
 */
const { isUuid } = require('./validators');

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function encodeCursor({ at, id }) {
  return Buffer.from(`${at}|${id}`, 'utf8').toString('base64url');
}

/** @returns {{at:string, id:string}|null} null khi con trỏ sai định dạng. */
function decodeCursor(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 120 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let text;
  try { text = Buffer.from(raw, 'base64url').toString('utf8'); } catch (_) { return null; }
  const parts = text.split('|');
  if (parts.length !== 2) return null;
  const [at, id] = parts;
  if (!ISO_RE.test(at) || Number.isNaN(Date.parse(at)) || !isUuid(id)) return null;
  return { at, id: id.toLowerCase() };
}

module.exports = { encodeCursor, decodeCursor };
