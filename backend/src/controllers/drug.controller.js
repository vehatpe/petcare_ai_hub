'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ drugService }) => ({
  list: wrap(async (req, res) => ok(res, await drugService.list(req.user))),
  create: wrap(async (req, res) => ok(res, await drugService.create(req.user, req.body), 'Đã thêm thuốc.')),
  update: wrap(async (req, res) => ok(res, await drugService.update(req.user, req.params.id, req.body), 'Đã cập nhật.')),
  remove: wrap(async (req, res) => ok(res, await drugService.remove(req.user, req.params.id), 'Đã gỡ thuốc.'))
});
