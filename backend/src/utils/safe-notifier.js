'use strict';
/**
 * Bọc việc phát thông báo cho các service nghiệp vụ (F6-C): MỌI bước tra cứu người nhận và gọi `notify` đều nằm
 * trong try/catch, nên lỗi thông báo KHÔNG BAO GIỜ làm đổi kết quả nghiệp vụ gốc. Thiếu `notificationService`
 * (test cũ không truyền) → no-op, KHÔNG chạy hàm tra cứu. Không ghi nội dung/tham số vào log (quy tắc 14b).
 * Chỉ gọi SAU khi transaction của nghiệp vụ đã commit.
 */
function createSafeNotifier({ models, notificationService }) {
  const enabled = Boolean(notificationService && typeof notificationService.notify === 'function' && models && models.notifications);
  return {
    enabled,
    /** Chạy `fn` (tra cứu + gọi send) và nuốt mọi lỗi. */
    async guard(fn) {
      if (!enabled) return undefined;
      try { return await fn(); } catch (_) { return undefined; }
    },
    /**
     * Gửi cho các user còn `active`; người thực hiện bị loại. Trả { created } (0 khi lỗi).
     * @param {string[]} userIds
     * @param {{type:string, params?:object, dedupeKey?:string}} payload
     * @param {{actorUserId?:string}} [opts]
     */
    async send(userIds, payload, { actorUserId = null } = {}) {
      if (!enabled) return { created: 0 };
      try {
        const ids = await models.notifications.filterActiveUserIds(userIds || []);
        if (!ids.length) return { created: 0 };
        return await notificationService.notify(ids, payload, { excludeUserId: actorUserId });
      } catch (_) {
        return { created: 0 };
      }
    }
  };
}

module.exports = { createSafeNotifier };
