'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = (s) => ({
  listOverdue: wrap(async (req, res) => ok(res, await s.listOverdue(req.user))),
  decideOverdue: wrap(async (req, res) => ok(res, await s.decideOverdue(req.user, req.params.id, req.body), 'Đã ghi nhận quyết định.')),
  checkIn: wrap(async (req, res) => ok(res, await s.checkIn(req.user, req.params.id, req.body), 'Đã tiếp nhận.')),
  undoCheckIn: wrap(async (req, res) => ok(res, await s.undoCheckIn(req.user, req.params.id), 'Đã hoàn tác.')),
  propose: wrap(async (req, res) => ok(res, await s.propose(req.user, req.params.id, req.body), 'Đã gửi đề xuất cho khách.')),
  answerProposal: wrap(async (req, res) => ok(res, await s.answerProposal(req.user, req.params.id, req.body), 'Đã ghi nhận trả lời.')),
  swapVet: wrap(async (req, res) => ok(res, await s.swapVet(req.user, req.params.id, req.body), 'Đã gửi yêu cầu đổi ca.')),
  createComplaint: wrap(async (req, res) => ok(res, await s.createComplaint(req.user, req.params.id, req.body), 'Đã gửi khiếu nại.')),
  listComplaints: wrap(async (req, res) => ok(res, await s.listComplaints(req.user))),
  actComplaint: wrap(async (req, res) => ok(res, await s.actComplaint(req.user, req.params.id, req.body), 'Đã cập nhật khiếu nại.')),
  listReviews: wrap(async (req, res) => ok(res, await s.listReviews(req.user))),
  replyReview: wrap(async (req, res) => ok(res, await s.replyReview(req.user, req.params.id, req.body), 'Đã trả lời.')),
  hideReview: wrap(async (req, res) => ok(res, await s.hideReview(req.user, req.params.id, req.body), 'Đã ẩn đánh giá.')),
  lookup: wrap(async (req, res) => ok(res, await s.lookup(req.user, req.body))),
  createCustomer: wrap(async (req, res) => ok(res, await s.createCustomer(req.user, req.body), 'Đã tạo tài khoản khách.')),
  counterBooking: wrap(async (req, res) => ok(res, await s.counterBooking(req.user, req.body), 'Đã đặt lịch tại quầy.')),
  sourceReport: wrap(async (req, res) => ok(res, await s.sourceReport(req.user, req.query)))
});
