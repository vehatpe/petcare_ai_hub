'use strict';
const { wrap, ok } = require('../utils/http');

/** Phản hồi tệp riêng tư: tên tải xuống cố định (không dùng tên tệp gốc), không cache, chặn sniff. */
function sendFile(res, { buffer, mime, ext }) {
  res.status(200);
  res.set({
    'Content-Type': mime,
    'Content-Disposition': `inline; filename="giay-to.${ext}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(buffer);
}

module.exports = ({ vetDocumentService }) => ({
  upload: wrap(async (req, res) => {
    const data = await vetDocumentService.upload(req.user, req.params.type, req.file);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, 'Đã tải lên giấy tờ.');
  }),

  getOwn: wrap(async (req, res) => sendFile(res, await vetDocumentService.getOwn(req.user, req.params.type))),

  remove: wrap(async (req, res) => {
    const data = await vetDocumentService.remove(req.user, req.params.type);
    res.setHeader('Cache-Control', 'no-store');
    ok(res, data, data.removed ? 'Đã xóa giấy tờ.' : 'Giấy tờ này chưa được tải lên.');
  }),

  adminGet: wrap(async (req, res) => sendFile(res, await vetDocumentService.adminGet(req.user, req.params.id, req.params.type))),

  facilityGet: wrap(async (req, res) => sendFile(res, await vetDocumentService.facilityGet(req.user, req.params.vetId, req.params.type)))
});
