'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ paymentService }) => ({
  summary: wrap(async (req, res) => ok(res, await paymentService.summary(req.user, req.params.id), 'Thành công.')),
  payOnline: wrap(async (req, res) => ok(res, await paymentService.payOnline(req.user, req.params.id, req.body), 'Đã thanh toán.')),
  recordCash: wrap(async (req, res) => ok(res, await paymentService.recordCash(req.user, req.params.id), 'Đã ghi nhận thu tiền mặt.')),
  issueInvoice: wrap(async (req, res) => ok(res, await paymentService.issueInvoice(req.user, req.params.id), 'Đã gửi hóa đơn cho khách.'))
});
