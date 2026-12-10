'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ authService }) => ({
  register: wrap(async (req, res) => {
    const data = await authService.register(req.body);
    ok(res, data, data.token ? 'Đăng ký thành công.' : 'Đăng ký thành công. Tài khoản đối tác đang chờ quản trị viên phê duyệt.', 201);
  }),
  login: wrap(async (req, res) => ok(res, await authService.login(req.body), 'Đăng nhập thành công.')),
  forgotPassword: wrap(async (req, res) => {
    const { message } = await authService.forgotPassword(req.body, { ip: req.ip });
    res.setHeader('Cache-Control', 'no-store');
    ok(res, null, message);
  }),
  resetPassword: wrap(async (req, res) => {
    const { message } = await authService.resetPassword(req.body);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, null, message);
  }),
  me: wrap(async (req, res) => ok(res, { user: await authService.getSelfUser(req.user) })),
  updateMe: wrap(async (req, res) => ok(res, await authService.updateProfile(req.user.id, req.body), 'Đã cập nhật thông tin tài khoản.')),
  changePassword: wrap(async (req, res) => {
    const data = await authService.changePassword(req.user.id, req.body);
    ok(res, data, 'Đổi mật khẩu thành công.');
  }),
  setAvatar: wrap(async (req, res) => ok(res, await authService.setAvatar(req.user.id, req.file.buffer), 'Đã cập nhật ảnh đại diện.')),
  clearAvatar: wrap(async (req, res) => ok(res, await authService.clearAvatar(req.user.id), 'Đã xóa ảnh đại diện.'))
});
