'use strict';
const { wrap, ok } = require('../utils/http');

const noStore = (res) => res.setHeader('Cache-Control', 'no-store');

module.exports = ({ clinicalService }) => {
  const reply = (fn, message) => wrap(async (req, res) => {
    const data = await fn(req);
    noStore(res);
    ok(res, data, message);
  });
  return {
    get: reply((req) => clinicalService.get(req.user, req.params.id), 'OK'),
    savePrescription: reply((req) => clinicalService.savePrescription(req.user, req.params.id, req.body), 'Đã lưu đơn thuốc.'),
    saveLabResults: reply((req) => clinicalService.saveLabResults(req.user, req.params.id, req.body), 'Đã lưu kết quả xét nghiệm.'),
    upload: reply((req) => clinicalService.upload(req.user, req.params.id, req.file, req.body?.title), 'Đã tải tệp lên.'),
    removeAttachment: reply((req) => clinicalService.removeAttachment(req.user, req.params.id, req.params.attachmentId), 'Đã xóa tệp.'),
    download: wrap(async (req, res) => {
      const { buffer, mime, ext } = await clinicalService.readAttachment(req.user, req.params.id, req.params.attachmentId);
      res.status(200).set({
        'Content-Type': mime,
        'Content-Disposition': `inline; filename="ho-so-kham.${ext}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.send(buffer);
    })
  };
};
