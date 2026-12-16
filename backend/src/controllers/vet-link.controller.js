'use strict';
const { wrap, ok, created } = require('../utils/http');

module.exports = (vetLinkService) => ({
  listMyFacilities: wrap(async (req, res) => ok(res, await vetLinkService.listMyFacilities(req.user))),
  requestLink: wrap(async (req, res) => created(res, await vetLinkService.requestLink(req.user, req.body), 'Đã gửi yêu cầu liên kết.')),
  leaveFacility: wrap(async (req, res) => ok(res, await vetLinkService.leaveFacility(req.user, req.params.id), 'Đã rời khỏi cơ sở.')),
  listProviderVetLinks: wrap(async (req, res) => {
    const { items, meta } = await vetLinkService.listProviderVetLinks(req.user, req.query);
    return ok(res, items, 'Thành công.', 200, meta);
  }),
  getProviderVetSchedule: wrap(async (req, res) => ok(res, await vetLinkService.getProviderVetSchedule(req.user, req.params.vetId))),
  approveLink: wrap(async (req, res) => ok(res, await vetLinkService.approveLink(req.user, req.params.vetId, req.body), 'Đã duyệt liên kết bác sĩ.')),
  changeWorkMode: wrap(async (req, res) => ok(res, await vetLinkService.changeWorkMode(req.user, req.params.vetId, req.body), 'Đã đổi hình thức làm việc.')),
  rejectLink: wrap(async (req, res) => ok(res, await vetLinkService.rejectLink(req.user, req.params.vetId), 'Đã từ chối yêu cầu liên kết.')),
  removeLink: wrap(async (req, res) => ok(res, await vetLinkService.removeLink(req.user, req.params.vetId), 'Đã gỡ liên kết bác sĩ.'))
});
