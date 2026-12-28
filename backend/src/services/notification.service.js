'use strict';
const crypto = require('node:crypto');
const { validation, notFound } = require('../utils/errors');
const { isUuid } = require('../utils/validators');
const { build, isKnownType, isTestOnlyType } = require('../utils/notification-types');
const { encodeCursor, decodeCursor } = require('../utils/notification-cursor');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DEDUPE_RE = /^[A-Za-z0-9:._|#-]{1,120}$/;
const SAFE_TYPE_RE = /^[a-z0-9._]{1,50}$/;

function parseLimit(raw) {
  if (raw === undefined || raw === '') return DEFAULT_LIMIT;
  if (typeof raw !== 'string' && typeof raw !== 'number') throw validation('Số dòng mỗi lượt phải là số nguyên từ 1.', { limit: 'Số dòng mỗi lượt phải là số nguyên từ 1.' });
  const text = String(raw).trim();
  if (!/^\d{1,9}$/.test(text) || Number(text) < 1) {
    throw validation('Số dòng mỗi lượt phải là số nguyên từ 1.', { limit: 'Số dòng mỗi lượt phải là số nguyên từ 1.' });
  }
  return Math.min(Number(text), MAX_LIMIT);
}

function parseUnread(raw) {
  if (raw === undefined || raw === '') return false;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw validation('Bộ lọc chưa đọc không hợp lệ.', { unread: 'Bộ lọc chưa đọc chỉ nhận 1 hoặc 0.' });
}

function parseBefore(raw) {
  if (raw === undefined || raw === '') return null;
  const cursor = decodeCursor(raw);
  if (!cursor) throw validation('Con trỏ phân trang không hợp lệ.', { before: 'Con trỏ phân trang không hợp lệ.' });
  return cursor;
}

function requireNotificationId(id) {
  if (!isUuid(id)) throw validation('Mã thông báo không hợp lệ.', { id: 'Mã thông báo không hợp lệ.' });
  return id.toLowerCase();
}

/** Khử trùng, bỏ rỗng/sai định dạng, loại người gây ra sự kiện. */
function normalizeRecipients(userIds, excludeUserId) {
  const list = Array.isArray(userIds) ? userIds : [userIds];
  const skip = typeof excludeUserId === 'string' ? excludeUserId.toLowerCase() : null;
  const out = new Set();
  for (const id of list) {
    if (typeof id !== 'string' || !isUuid(id)) continue;
    const v = id.toLowerCase();
    if (v !== skip) out.add(v);
  }
  return [...out];
}

/**
 * Dịch vụ thông báo trong ứng dụng.
 * `notify` là GHI NHẬN PHỤ, best-effort: KHÔNG BAO GIỜ ném lỗi. Nơi gọi nên gọi SAU khi nghiệp vụ gốc đã commit;
 * chỉ truyền `{ tx }` khi thật sự cần thông báo cùng transaction (lỗi SQL nghiêm trọng như deadlock vẫn hủy transaction đó).
 */
function createNotificationService({ models, config, clock = () => new Date(), logger = console }) {
  const warn = (type, e) => {
    try {
      const safeType = typeof type === 'string' && SAFE_TYPE_RE.test(type) ? type : 'invalid';
      const code = e && (e.code || e.number || e.originalError?.number || e.name) ? String(e.code || e.number || e.originalError?.number || e.name) : 'unknown';
      logger?.warn?.('[notification] notify_failed', { type: safeType, code });
    } catch (_) { /* nhật ký lỗi không được làm hỏng nghiệp vụ */ }
  };

  return {
    /**
     * @param {string|string[]} userIds người nhận (khử trùng, bỏ rỗng)
     * @param {{type:string, params?:object, dedupeKey?:string}} payload
     * @param {{tx?:object, excludeUserId?:string}} [opts] `excludeUserId`: người gây ra sự kiện, không nhận thông báo của chính mình
     * @returns {Promise<{created:number}>}
     */
    async notify(userIds, payload, opts = {}) {
      const type = payload && payload.type;
      try {
        const excludeUserId = opts?.excludeUserId ?? payload?.excludeUserId;
        const recipients = normalizeRecipients(userIds, excludeUserId);
        if (!recipients.length) return { created: 0 };
        if (!isKnownType(type)) throw new Error('unknown_type');
        if (isTestOnlyType(type) && config?.nodeEnv === 'production') throw new Error('test_type_in_production');
        let dedupeKey = null;
        if (payload.dedupeKey !== undefined && payload.dedupeKey !== null) {
          if (typeof payload.dedupeKey !== 'string' || !DEDUPE_RE.test(payload.dedupeKey)) throw new Error('invalid_dedupe_key');
          dedupeKey = payload.dedupeKey;
        }
        const content = build(type, payload.params || {});
        const createdAt = clock();
        const rows = recipients.map((userId) => ({
          id: crypto.randomUUID(), userId, type, ...content, dedupeKey, createdAt
        }));
        // Chèn từng dòng và bắt lỗi riêng: một người nhận lỗi (vd. tài khoản vừa bị xóa) không chặn những người còn lại.
        let created = 0;
        let firstError = null;
        for (const row of rows) {
          try {
            const r = await models.notifications.insert(row, opts?.tx);
            if (r.inserted) created += 1;
          } catch (e) {
            if (opts.strict) throw e;
            if (!firstError) firstError = e;
          }
        }
        if (firstError) warn(type, firstError);
        return { created };
      } catch (e) {
        if (opts.strict) throw e;
        warn(type, e);
        return { created: 0 };
      }
    },

    async list(user, query = {}) {
      const limit = parseLimit(query.limit);
      const unreadOnly = parseUnread(query.unread);
      const before = parseBefore(query.before);
      const { items, nextCursor } = await models.notifications.listByUser(user.id, { limit, before, unreadOnly });
      return { items, nextCursor: nextCursor ? encodeCursor(nextCursor) : null, limit };
    },

    async unreadCount(user) {
      return { count: await models.notifications.countUnread(user.id) };
    },

    /** Thông báo không thuộc người gọi trả 404 giống như không tồn tại (không lộ sự tồn tại). */
    async markRead(user, id) {
      const notificationId = requireNotificationId(id);
      const affected = await models.notifications.markRead(user.id, notificationId, clock());
      if (!affected) throw notFound('Không tìm thấy thông báo.');
      return { id: notificationId, isRead: true, unreadCount: await models.notifications.countUnread(user.id) };
    },

    async markAllRead(user) {
      const updated = await models.notifications.markAllRead(user.id, clock());
      return { updated, unreadCount: await models.notifications.countUnread(user.id) };
    }
  };
}

module.exports = { createNotificationService };
