'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ adminService }) => ({
  listUsers: wrap(async (req, res) => {
    const { users, meta } = await adminService.listUsers(req.query);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, { users }, 'Lấy danh sách người dùng thành công.', 200, meta);
  }),

  approve: wrap(async (req, res) => {
    const data = await adminService.approve(req.user.id, req.params.id, req.body || {});
    ok(res, data, 'Phê duyệt đối tác thành công.');
  }),

  reject: wrap(async (req, res) => {
    const data = await adminService.reject(req.user.id, req.params.id, req.body || {});
    ok(res, data, 'Từ chối đối tác thành công.');
  }),

  disable: wrap(async (req, res) => {
    const data = await adminService.disable(req.user.id, req.params.id);
    ok(res, data, 'Khóa tài khoản thành công.');
  }),

  enable: wrap(async (req, res) => {
    const data = await adminService.enable(req.user.id, req.params.id);
    ok(res, data, 'Mở khóa tài khoản thành công.');
  }),

  // R2A: mật khẩu tạm chỉ xuất hiện đúng MỘT lần trong phản hồi này (no-store: không cache, không lưu lịch sử).
  setTempPassword: wrap(async (req, res) => {
    const data = await adminService.setTempPassword(req.user.id, req.params.id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    ok(res, data, 'Đã đặt mật khẩu tạm. Hãy chuyển cho người dùng ngay, mật khẩu sẽ không hiển thị lại.');
  }),

  getProviderLicenseDocument: wrap(async (req, res) => {
    const { buffer, mime, ext } = await adminService.getProviderLicenseDocument(req.user, req.params.id);
    res.status(200);
    res.set({
      'Content-Type': mime,
      'Content-Disposition': `inline; filename="giay-phep.${ext}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.send(buffer);
  }),

  listProviders: wrap(async (req, res) => {
    const { items, meta } = await adminService.listProviders(req.query);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, { items }, 'Lấy danh sách cơ sở thành công.', 200, meta);
  }),

  // R5: lịch hẹn cho admin (chỉ đọc). no-store: dữ liệu vận hành, không cache ở trình duyệt/proxy.
  listBookings: wrap(async (req, res) => {
    const { items, meta } = await adminService.listBookings(req.query);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, { items }, 'Lấy danh sách lịch hẹn thành công.', 200, meta);
  }),

  getBooking: wrap(async (req, res) => {
    const data = await adminService.getBooking(req.user.id, req.params.id);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, 'Lấy chi tiết lịch hẹn thành công.');
  }),

  setProviderParent: wrap(async (req, res) =>
    ok(res, await adminService.setProviderParent(req.user, req.params.id, req.body), 'Đã cập nhật cơ sở cha.')),

  listProviderBranches: wrap(async (req, res) =>
    ok(res, await adminService.listProviderBranches(req.params.id))),

  approveLicenseRenewal: wrap(async (req, res) =>
    ok(res, await adminService.approveLicenseRenewal(req.user.id, req.params.id, req.body), 'Đã xác nhận gia hạn chứng chỉ hành nghề.')),

  rejectLicenseRenewal: wrap(async (req, res) =>
    ok(res, await adminService.rejectLicenseRenewal(req.user.id, req.params.id), 'Đã từ chối yêu cầu gia hạn chứng chỉ hành nghề.')),

  updateVetLicense: wrap(async (req, res) =>
    ok(res, await adminService.updateVetLicense(req.user.id, req.params.id, req.body), 'Đã cập nhật thông tin chứng chỉ hành nghề.'))
});
