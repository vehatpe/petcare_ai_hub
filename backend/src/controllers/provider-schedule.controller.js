'use strict';
const { wrap, ok } = require('../utils/http');

module.exports = ({ providerScheduleService }) => ({
  getSchedule: wrap(async (req, res) => {
    const data = await providerScheduleService.getSchedule(req.user);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data);
  }),

  updateSchedule: wrap(async (req, res) => {
    const data = await providerScheduleService.updateSchedule(req.user, req.body);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, 'Đã cập nhật lịch làm việc.');
  }),

  addDayOff: wrap(async (req, res) => {
    const data = await providerScheduleService.addDayOff(req.user, req.body);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, 'Đã thêm ngày nghỉ.', 201);
  }),

  removeDayOff: wrap(async (req, res) => {
    const data = await providerScheduleService.removeDayOff(req.user, req.params.id);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, 'Đã xóa ngày nghỉ.');
  })
});
