'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = (chainService) => ({
  view: wrap(async (req, res) => ok(res, await chainService.view(req.user))),
  request: wrap(async (req, res) => ok(res, await chainService.request(req.user, req.body), 'Đã gửi yêu cầu liên kết.')),
  leave: wrap(async (req, res) => ok(res, await chainService.requestLeave(req.user), 'Đã gửi yêu cầu rời chuỗi.')),
  overdueLeaves: wrap(async (req, res) => ok(res, await chainService.overdueLeaves(req.user))),
  decide: wrap(async (req, res) => ok(res, await chainService.decide(req.user, req.params.id, req.body?.decision, req.body), 'Đã xử lý yêu cầu.')),
  removeBranch: wrap(async (req, res) => ok(res, await chainService.removeBranch(req.user, req.params.id), 'Đã gỡ chi nhánh.')),
  report: wrap(async (req, res) => ok(res, await chainService.report(req.user, req.query)))
});
