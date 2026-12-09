'use strict';

const { ok } = require('../utils/http');

module.exports = (service) => ({
  getSchedule: async (req, res, next) => {
    try {
      const data = await service.getSchedule(req.user, req.query);
      return ok(res, data);
    } catch (e) { return next(e); }
  },
  getOverview: async (req, res, next) => {
    try {
      const data = await service.getOverview(req.user);
      return ok(res, data);
    } catch (e) { return next(e); }
  },
  updateSchedule: async (req, res, next) => {
    try {
      const data = await service.updateSchedule(req.user, req.body);
      return ok(res, data, 'Đã cập nhật lịch làm việc.');
    } catch (e) { return next(e); }
  },
  addAbsence: async (req, res, next) => {
    try {
      const data = await service.addAbsence(req.user, req.body);
      return ok(res, data, 'Đã thêm lịch vắng.', 201);
    } catch (e) { return next(e); }
  },
  updateAbsence: async (req, res, next) => {
    try {
      const data = await service.updateAbsence(req.user, req.params.id, req.body);
      return ok(res, data, 'Đã cập nhật lịch vắng.');
    } catch (e) { return next(e); }
  },
  removeAbsence: async (req, res, next) => {
    try {
      const data = await service.removeAbsence(req.user, req.params.id);
      return ok(res, data, 'Đã xóa lịch vắng.');
    } catch (e) { return next(e); }
  }
});
