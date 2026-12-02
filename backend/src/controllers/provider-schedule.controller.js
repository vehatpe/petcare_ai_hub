'use strict';
const { ok } = require('../utils/http');

function createProviderScheduleController(scheduleService) {
  return {
    getSchedule: async (req, res, next) => {
      try {
        return ok(res, await scheduleService.getSchedule(req.user));
      } catch (e) {
        return next(e);
      }
    },
    updateSchedule: async (req, res, next) => {
      try {
        return ok(res, await scheduleService.updateSchedule(req.user, req.body), 'Đã cập nhật lịch làm việc.');
      } catch (e) {
        return next(e);
      }
    },
    addDayOff: async (req, res, next) => {
      try {
        return ok(res, await scheduleService.addDayOff(req.user, req.body), 'Đã thêm ngày nghỉ.', 201);
      } catch (e) {
        return next(e);
      }
    },
    removeDayOff: async (req, res, next) => {
      try {
        return ok(res, await scheduleService.removeDayOff(req.user, req.params.id), 'Đã xóa ngày nghỉ.');
      } catch (e) {
        return next(e);
      }
    }
  };
}

module.exports = { createProviderScheduleController };
