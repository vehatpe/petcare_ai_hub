'use strict';
const { wrap, ok } = require('../utils/http');

/** Dữ liệu thông báo là dữ liệu riêng: không cho trình duyệt/proxy lưu bộ nhớ đệm. */
const noStore = (res) => res.setHeader('Cache-Control', 'no-store');

module.exports = ({ notificationService }) => ({
  list: wrap(async (req, res) => {
    const { items, nextCursor, limit } = await notificationService.list(req.user, req.query);
    noStore(res);
    return ok(res, { items, nextCursor }, 'Thành công.', 200, { limit, hasMore: nextCursor !== null });
  }),

  unreadCount: wrap(async (req, res) => {
    const data = await notificationService.unreadCount(req.user);
    noStore(res);
    return ok(res, data);
  }),

  markRead: wrap(async (req, res) => {
    const data = await notificationService.markRead(req.user, req.params.id);
    noStore(res);
    return ok(res, data, 'Đã đánh dấu đã đọc.');
  }),

  markAllRead: wrap(async (req, res) => {
    const data = await notificationService.markAllRead(req.user);
    noStore(res);
    return ok(res, data, 'Đã đánh dấu tất cả là đã đọc.');
  })
});
