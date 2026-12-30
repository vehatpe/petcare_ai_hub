'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ paymentService }) => ({
  summary: wrap(async (req, res) => ok(res, await paymentService.summary(req.user, req.params.id), 'Thành công.')),
  payOnline: wrap(async (req, res) => ok(res, await paymentService.payOnline(req.user, req.params.id, req.body), 'Đã báo chuyển khoản, chờ cơ sở đối chiếu.')),
  recordCash: wrap(async (req, res) => ok(res, await paymentService.recordCash(req.user, req.params.id, req.body), 'Đã ghi nhận khoản thu.')),
  settlements: wrap(async (req, res) => ok(res, await paymentService.settlement.overview(req.user, req.query))),
  sendTransfer: wrap(async (req, res) => ok(res, await paymentService.settlement.send(req.user, req.params.id, req.body), 'Đã ghi nhận chuyển tiền.')),
  receiveTransfer: wrap(async (req, res) => ok(res, await paymentService.settlement.receive(req.user, req.params.id), 'Đã xác nhận nhận tiền.')),
  transferNotReceived: wrap(async (req, res) => ok(res, await paymentService.settlement.notReceived(req.user, req.params.id, req.body), 'Đã báo chưa nhận được.')),
  transferQuote: wrap(async (req, res) => ok(res, await paymentService.settlement.transferQuote(req.user, req.params.id, req.query))),
  tasks: wrap(async (req, res) => ok(res, await paymentService.tasks(req.user))),
  decideClaim: wrap(async (req, res) => ok(res, await paymentService.decideClaim(req.user, req.params.id, req.params.paymentId, req.body), 'Đã đối chiếu.')),
  disputeClaim: wrap(async (req, res) => ok(res, await paymentService.disputeClaim(req.user, req.params.id, req.params.paymentId, req.body), 'Đã gửi khiếu nại, quản trị viên sẽ kiểm tra.')),
  voidPayment: wrap(async (req, res) => ok(res, await paymentService.voidPayment(req.user, req.params.id, req.params.paymentId, req.body), 'Đã hủy phiếu thu.')),
  markRefunded: wrap(async (req, res) => ok(res, await paymentService.markRefunded(req.user, req.params.id, req.params.paymentId, req.body), 'Đã ghi nhận hoàn tiền.')),
  dispensable: wrap(async (req, res) => ok(res, await paymentService.dispensable(req.user, req.params.id))),
  dispense: wrap(async (req, res) => ok(res, await paymentService.dispense(req.user, req.params.id, req.body), 'Đã thêm thuốc vào thanh toán.')),
  addCharge: wrap(async (req, res) => ok(res, await paymentService.addCharge(req.user, req.params.id, req.body), 'Đã thêm phí.')),
  voidCharge: wrap(async (req, res) => ok(res, await paymentService.voidCharge(req.user, req.params.id, req.params.chargeId, req.body), 'Đã hủy dòng phí.')),
  issueInvoice: wrap(async (req, res) => ok(res, await paymentService.issueInvoice(req.user, req.params.id), 'Đã gửi hóa đơn cho khách.'))
});
