'use strict';
const express = require('express');
const { createRateLimiters } = require('../middlewares/rate-limiters');
const { uploadSingle } = require('../middlewares/upload');
const { uuidParam } = require('../utils/http');
const { notFound } = require('../utils/errors');
const { isDocType } = require('../utils/vet-documents');

const providerIdParam = (req, res, next) => {
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(String(req.params.id || ''))) {
    return next(notFound('Không tìm thấy giấy phép của cơ sở.'));
  }
  return next();
};

const slugParam = (req, res, next) => {
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(String(req.params.slug || ''))) {
    return next(notFound());
  }
  return next();
};

const docTypeParam = (req, res, next) => (isDocType(req.params.type) ? next() : next(notFound('Không tìm thấy tệp giấy tờ.')));

const mk = (name, deps) => require(`../controllers/${name}.controller`)(deps);

function createRouter({ services, mw, config, models }) {
  const r = express.Router();
  const c = {
    auth: mk('auth', services), catalog: mk('catalog', services), pet: mk('pet', services),
    health: mk('health', services), booking: mk('booking', services), review: mk('review', services), dashboard: mk('dashboard', services), ai: mk('ai', services),
    admin: mk('admin', services), provider: mk('provider', services),
    providerSchedule: mk('provider-schedule', services),
    vetSchedule: require('../controllers/vet-schedule.controller')(services.vetScheduleService),
    vetLink: require('../controllers/vet-link.controller')(services.vetLinkService),
    knowledgeReview: mk('knowledge-review', services),
    vetDocument: mk('vet-document', services),
    notification: mk('notification', services),
    payment: mk('payment', services),
    drug: mk('drug', services),
    chain: require('../controllers/chain.controller')(services.chainService),
    care: require('../controllers/care.controller')(services.careService),
    clinical: mk('clinical', services)
  };
  const { authenticate, requireRole } = mw;
  const customer = [authenticate, requireRole('customer')];
  const admin = [authenticate, requireRole('admin')];
  const provider = [authenticate, requireRole('provider')];
  const providerOrAdmin = [authenticate, requireRole('provider', 'admin')];

  const { authLimiter, meLimiter, aiLimiter, changePasswordLimiter, uploadLimiter, profileLimiter, documentViewLimiter, notificationLimiter, forgotPasswordLimiter, resetPasswordLimiter, bookingLimiter } = createRateLimiters(config);

  // Health check endpoint (public, reports DB connectivity)
  r.get('/health', async (req, res) => {
    try {
      const dbOk = models?.ping ? await models.ping() : true;
      if (!dbOk) {
        return res.status(503).json({ success: false, data: { status: 'down', database: 'disconnected' }, message: 'Hệ thống đang gặp sự cố.' });
      }
      return res.status(200).json({ success: true, data: { status: 'ok', database: 'connected' }, message: 'Hệ thống hoạt động bình thường.' });
    } catch (_) {
      return res.status(503).json({ success: false, data: { status: 'down', database: 'disconnected' }, message: 'Hệ thống đang gặp sự cố.' });
    }
  });

  r.post('/auth/register', authLimiter, c.auth.register);
  r.post('/auth/login', authLimiter, c.auth.login);
  // R2A: quên/đặt lại mật khẩu — công khai (không authenticate), mỗi route một limiter riêng.
  r.post('/auth/forgot-password', forgotPasswordLimiter, c.auth.forgotPassword);
  r.post('/auth/reset-password', resetPasswordLimiter, c.auth.resetPassword);
  r.get('/auth/me', meLimiter, authenticate, c.auth.me);
  r.put('/auth/me', authenticate, profileLimiter, c.auth.updateMe);
  r.put('/auth/me/avatar', authenticate, uploadLimiter, uploadSingle('avatar', config), c.auth.setAvatar);
  r.delete('/auth/me/avatar', authenticate, c.auth.clearAvatar);
  r.post('/auth/change-password', authenticate, changePasswordLimiter, c.auth.changePassword);

  // Hộp thông báo: mọi vai trò đã đăng nhập, chỉ đọc/ghi thông báo của CHÍNH MÌNH (không phân quyền theo vai trò).
  r.get('/notifications', authenticate, notificationLimiter, c.notification.list);
  r.get('/notifications/unread-count', authenticate, notificationLimiter, c.notification.unreadCount);
  r.post('/notifications/read-all', authenticate, notificationLimiter, c.notification.markAllRead);
  r.post('/notifications/:id/read', authenticate, notificationLimiter, c.notification.markRead);

  r.get('/providers', c.catalog.providers);
  r.get('/providers/:id/reviews', c.review.listPublic);
  r.get('/services', c.catalog.services);
  r.get('/services/:id', c.catalog.service);
  r.get('/services/:id/slots', c.catalog.slots);
  r.get('/services/:id/vets', c.catalog.vets);

  r.get('/pets', customer, c.pet.list);
  r.post('/pets', customer, c.pet.create);
  // Hồ sơ khám gửi chủ nuôi: chủ lịch và bác sĩ được gắn xem; chỉ bác sĩ được gắn ghi.
  const recordParty = [authenticate, requireRole('customer', 'vet')];
  const vetOnly = [authenticate, requireRole('vet')];
  r.get('/bookings/:id/records', recordParty, uuidParam('id'), c.clinical.get);
  r.put('/bookings/:id/records/prescription', vetOnly, uuidParam('id'), c.clinical.savePrescription);
  r.put('/bookings/:id/records/lab-results', vetOnly, uuidParam('id'), c.clinical.saveLabResults);
  r.post('/bookings/:id/records/attachments', vetOnly, uuidParam('id'), uploadLimiter, uploadSingle('document', config, { label: 'Tệp' }), c.clinical.upload);
  r.delete('/bookings/:id/records/attachments/:attachmentId', vetOnly, uuidParam('id'), uuidParam('attachmentId'), c.clinical.removeAttachment);
  r.get('/bookings/:id/records/attachments/:attachmentId', recordParty, uuidParam('id'), uuidParam('attachmentId'), documentViewLimiter, c.clinical.download);

  r.get('/pets/:id', customer, uuidParam('id'), c.pet.get);
  r.put('/pets/:id', customer, uuidParam('id'), c.pet.update);
  r.post('/pets/:id/photo', customer, uuidParam('id'), uploadLimiter, uploadSingle('photo', config), c.pet.setPhoto);
  r.delete('/pets/:id/photo', customer, uuidParam('id'), c.pet.clearPhoto);
  r.delete('/pets/:id', customer, uuidParam('id'), c.pet.remove);

  r.get('/health-records', customer, c.health.aggregate);
  r.post('/pets/:id/weights', customer, uuidParam('id'), c.health.addWeight);
  r.delete('/pets/:id/weights/:metricId', customer, uuidParam('id'), uuidParam('metricId'), c.health.deleteWeight);
  r.post('/pets/:id/vaccinations', customer, uuidParam('id'), c.health.addVaccination);
  r.delete('/pets/:id/vaccinations/:vaccinationId', customer, uuidParam('id'), uuidParam('vaccinationId'), c.health.deleteVaccination);
  r.get('/pets/:id/medical-records', customer, uuidParam('id'), c.health.listMedicalRecords);

  r.get('/bookings', customer, c.booking.list);
  r.post('/bookings', customer, bookingLimiter, c.booking.create);
  const bookingParty = [authenticate, requireRole('customer', 'provider')];
  const moneyViewer = [authenticate, requireRole('customer', 'provider', 'admin')];
  r.get('/provider/chain', provider, c.chain.view);
  r.get('/provider/chain/report', provider, c.chain.report);
  r.post('/provider/chain/requests', provider, c.chain.request);
  r.post('/provider/chain/leave', provider, c.chain.leave);
  r.get('/admin/chain/overdue-leaves', admin, c.chain.overdueLeaves);
  r.patch('/provider/chain/requests/:id', provider, uuidParam('id'), c.chain.decide);
  r.delete('/provider/chain/branches/:id', provider, c.chain.removeBranch);
  r.get('/provider/money-tasks', provider, c.payment.tasks);
  r.get('/provider/settlements', provider, c.payment.settlements);
  r.patch('/provider/settlements/:id/send', provider, uuidParam('id'), c.payment.sendTransfer);
  r.patch('/provider/settlements/:id/receive', provider, uuidParam('id'), c.payment.receiveTransfer);
  r.patch('/provider/settlements/:id/not-received', provider, uuidParam('id'), c.payment.transferNotReceived);
  r.get('/bookings/:id/transfer-quote', customer, uuidParam('id'), c.payment.transferQuote);
  r.get('/admin/money-tasks', admin, c.payment.tasks);
  r.get('/bookings/:id/payments', moneyViewer, uuidParam('id'), c.payment.summary);
  r.patch('/bookings/:id/payments/:paymentId/decision', providerOrAdmin, uuidParam('id'), uuidParam('paymentId'), c.payment.decideClaim);
  r.post('/bookings/:id/payments/:paymentId/dispute', customer, uuidParam('id'), uuidParam('paymentId'), c.payment.disputeClaim);
  r.post('/bookings/:id/payments/:paymentId/void', provider, uuidParam('id'), uuidParam('paymentId'), c.payment.voidPayment);
  r.patch('/bookings/:id/payments/:paymentId/refunded', providerOrAdmin, uuidParam('id'), uuidParam('paymentId'), c.payment.markRefunded);
  r.get('/bookings/:id/dispense', provider, uuidParam('id'), c.payment.dispensable);
  r.post('/bookings/:id/dispense', provider, uuidParam('id'), c.payment.dispense);
  r.get('/provider/drugs', provider, c.drug.list);
  r.post('/provider/drugs', provider, c.drug.create);
  r.put('/provider/drugs/:id', provider, uuidParam('id'), c.drug.update);
  r.delete('/provider/drugs/:id', provider, uuidParam('id'), c.drug.remove);
  r.post('/bookings/:id/charges', provider, uuidParam('id'), c.payment.addCharge);
  r.post('/bookings/:id/charges/:chargeId/void', provider, uuidParam('id'), uuidParam('chargeId'), c.payment.voidCharge);
  r.post('/bookings/:id/payments', customer, uuidParam('id'), c.payment.payOnline);
  r.post('/bookings/:id/payments/cash', provider, uuidParam('id'), c.payment.recordCash);
  r.post('/bookings/:id/invoice', provider, uuidParam('id'), c.payment.issueInvoice);
  r.post('/bookings/:id/review', customer, uuidParam('id'), c.review.create);
  r.get('/bookings/:id/reschedule-slots', customer, uuidParam('id'), c.booking.rescheduleSlots);
  r.get('/bookings/:id/reschedule-vets', customer, uuidParam('id'), c.booking.rescheduleVets);
  r.get('/bookings/:id/reschedule-options', customer, uuidParam('id'), c.booking.rescheduleOptions);
  r.post('/bookings/:id/reschedule', customer, uuidParam('id'), c.booking.reschedule);
  r.get('/bookings/:id/transfer-options', customer, uuidParam('id'), c.booking.transferOptions);
  r.post('/bookings/:id/transfer-branch', customer, uuidParam('id'), c.booking.transferBranch);
  r.patch('/bookings/:id/cancel', authenticate, requireRole('customer', 'provider'), uuidParam('id'), c.booking.cancel);
  r.patch('/bookings/:id/confirm', provider, uuidParam('id'), c.booking.confirm);
  r.patch('/bookings/:id/complete', provider, uuidParam('id'), c.booking.complete);
  r.patch('/bookings/:id/no-show', provider, uuidParam('id'), c.booking.noShow);
  r.patch('/bookings/:id/vet', provider, uuidParam('id'), c.booking.assignVet);
  r.get('/bookings/:id/assignable-vets', provider, uuidParam('id'), c.booking.assignableVets);

  r.get('/admin/revenue', admin, c.booking.adminRevenue);
  r.get('/provider/bookings', provider, c.booking.listForProvider);
  r.get('/provider/bookings/:id/health-screening', provider, uuidParam('id'), c.booking.healthScreening);
  r.get('/provider/reviews', provider, c.review.listOwn);

  const vet = [authenticate, requireRole('vet')];
  r.get('/vet/overview', vet, c.health.getVetOverview);
  r.get('/vet/bookings', vet, c.health.listVetBookings);
  r.get('/vet/bookings/:id', vet, uuidParam('id'), c.health.getVetBookingDetail);
  r.patch('/vet/bookings/:id/complete', vet, uuidParam('id'), c.booking.completeByVet);
  r.get('/vet/facilities', vet, c.vetLink.listMyFacilities);
  r.post('/vet/facilities/requests', vet, c.vetLink.requestLink);
  r.post('/vet/facilities/:id/leave', vet, providerIdParam, c.vetLink.leaveFacility);
  r.put('/vet/profile/documents/:type', vet, docTypeParam, uploadLimiter, uploadSingle('document', config, { label: 'Tệp giấy tờ' }), c.vetDocument.upload);
  r.get('/vet/profile/documents/:type', vet, docTypeParam, documentViewLimiter, c.vetDocument.getOwn);
  r.delete('/vet/profile/documents/:type', vet, docTypeParam, c.vetDocument.remove);
  r.get('/vet/schedule', vet, c.vetSchedule.getSchedule);
  r.get('/vet/schedule/overview', vet, c.vetSchedule.getOverview);
  r.put('/vet/schedule', vet, c.vetSchedule.updateSchedule);
  r.post('/vet/absences', vet, c.vetSchedule.addAbsence);
  r.put('/vet/absences/:id', vet, uuidParam('id'), c.vetSchedule.updateAbsence);
  r.delete('/vet/absences/:id', vet, uuidParam('id'), c.vetSchedule.removeAbsence);
  r.post('/vet/bookings/:id/medical-record', vet, uuidParam('id'), c.health.addMedicalRecordForBooking);
  r.post('/vet/bookings/:id/medical-record/addenda', vet, uuidParam('id'), c.health.addAddendumForBooking);
  r.post('/vet/bookings/:id/vitals', vet, uuidParam('id'), c.health.addVitalsForBooking);
  r.post('/vet/bookings/:id/vaccinations', vet, uuidParam('id'), c.health.addVaccinationForBooking);

  r.get('/dashboard/customer', customer, c.dashboard.customer);
  r.post('/ai/chat', customer, aiLimiter, c.ai.chat);
  r.get('/ai/sessions', customer, c.ai.listSessions);
  r.get('/ai/sessions/:id/messages', customer, uuidParam('id'), c.ai.listMessages);
  r.delete('/ai/sessions/:id', customer, uuidParam('id'), c.ai.deleteSession);

  r.get('/admin/users', admin, c.admin.listUsers);
  r.post('/admin/users/:id/approve', admin, uuidParam('id'), c.admin.approve);
  r.post('/admin/users/:id/reject', admin, uuidParam('id'), c.admin.reject);
  r.post('/admin/users/:id/disable', admin, uuidParam('id'), c.admin.disable);
  r.post('/admin/users/:id/enable', admin, uuidParam('id'), c.admin.enable);
  r.post('/admin/users/:id/temp-password', admin, changePasswordLimiter, uuidParam('id'), c.admin.setTempPassword);
  r.post('/admin/users/:id/license-renewal/approve', admin, uuidParam('id'), c.admin.approveLicenseRenewal);
  r.post('/admin/users/:id/license-renewal/reject', admin, uuidParam('id'), c.admin.rejectLicenseRenewal);
  r.patch('/admin/users/:id/vet-license', admin, uuidParam('id'), c.admin.updateVetLicense);
  r.get('/admin/users/:id/vet-documents/:type', admin, uuidParam('id'), docTypeParam, documentViewLimiter, c.vetDocument.adminGet);
  r.get('/admin/bookings', admin, c.admin.listBookings);
  r.get('/admin/bookings/:id', admin, uuidParam('id'), c.admin.getBooking);
  r.get('/admin/providers', admin, c.admin.listProviders);
  r.get('/admin/providers/:id/license-document', admin, providerIdParam, c.admin.getProviderLicenseDocument);
  r.patch('/admin/providers/:id/parent', admin, providerIdParam, c.admin.setProviderParent);
  r.get('/admin/providers/:id/branches', admin, providerIdParam, c.admin.listProviderBranches);

  // Knowledge review routes (S28)
  const kr = require('../controllers/knowledge-review.controller')(services);
  r.get('/admin/overview', admin, kr.overview);
  r.get('/admin/knowledge', admin, kr.listDocs);
  r.get('/admin/knowledge/:slug', admin, slugParam, kr.getDoc);
  r.post('/admin/knowledge/:slug/approve', admin, slugParam, kr.approve);
  r.post('/admin/knowledge/:slug/reject', admin, slugParam, kr.reject);

  r.get('/provider/profile', provider, c.provider.getProfile);
  r.get('/provider/overview', provider, c.provider.getOverview);
  r.get('/provider/revenue', provider, c.provider.getRevenue);
  r.put('/provider/profile', provider, c.provider.updateProfile);
  r.put('/provider/profile/license-document', provider, uploadLimiter, uploadSingle('document', config, { label: 'Tệp giấy phép' }), c.provider.setLicenseDocument);
  r.delete('/provider/profile/license-document', provider, c.provider.clearLicenseDocument);
  r.get('/provider/profile/license-document', provider, c.provider.getLicenseDocument);

  r.get('/provider/schedule', provider, c.providerSchedule.getSchedule);
  r.put('/provider/schedule', provider, c.providerSchedule.updateSchedule);
  r.post('/provider/days-off', provider, c.providerSchedule.addDayOff);
  r.put('/provider/days-off/:id', provider, c.providerSchedule.updateDayOff);
  r.delete('/provider/days-off/:id', provider, c.providerSchedule.removeDayOff);
  r.get('/provider/vet-links', provider, c.vetLink.listProviderVetLinks);
  r.get('/provider/vet-links/:vetId/schedule', provider, uuidParam('vetId'), c.vetLink.getProviderVetSchedule);
  r.get('/provider/vet-links/:vetId/documents/:type', provider, uuidParam('vetId'), docTypeParam, documentViewLimiter, c.vetDocument.facilityGet);
  r.post('/provider/vet-links/:vetId/approve', provider, uuidParam('vetId'), c.vetLink.approveLink);
  r.patch('/provider/vet-links/:vetId/work-mode', provider, uuidParam('vetId'), c.vetLink.changeWorkMode);
  r.post('/provider/vet-links/:vetId/reject', provider, uuidParam('vetId'), c.vetLink.rejectLink);
  r.post('/provider/vet-links/:vetId/remove', provider, uuidParam('vetId'), c.vetLink.removeLink);

  r.get('/provider/services', provider, c.provider.listServices);
  r.post('/provider/services', provider, c.provider.createService);
  r.put('/provider/services/:id', provider, c.provider.updateService);
  r.post('/provider/services/:id/disable', provider, c.provider.disableService);
  r.post('/provider/services/:id/enable', provider, c.provider.enableService);

  r.post('/provider/vets', providerOrAdmin, c.provider.createVet);
  r.get('/provider/vets/options', providerOrAdmin, c.provider.listVetOptions);
  r.get('/provider/vets', providerOrAdmin, c.provider.listVets);
  r.post('/provider/vets/:id/disable', providerOrAdmin, uuidParam('id'), c.provider.disableVet);
  r.post('/provider/vets/:id/enable', providerOrAdmin, uuidParam('id'), c.provider.enableVet);
  // Tiếp đón, tại quầy, đổi giờ, đổi ca, khiếu nại, đánh giá
  const counterLimiter = require('express-rate-limit')({ windowMs: 10 * 60000, max: 30, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user?.id || req.ip,
    handler: (req, res) => res.status(429).json({ success: false, data: null, message: 'Tra cứu quá nhiều lần, vui lòng thử lại sau.' }) });
  const complaintParty = [authenticate, requireRole('customer', 'provider', 'admin')];
  r.post('/bookings/:id/check-in', provider, uuidParam('id'), c.care.checkIn);
  r.delete('/bookings/:id/check-in', provider, uuidParam('id'), c.care.undoCheckIn);
  r.post('/bookings/:id/proposals', provider, uuidParam('id'), c.care.propose);
  r.patch('/proposals/:id', customer, uuidParam('id'), c.care.answerProposal);
  r.post('/vet/bookings/:id/swap', vet, uuidParam('id'), c.care.swapVet);
  r.post('/bookings/:id/complaints', customer, uuidParam('id'), c.care.createComplaint);
  r.get('/complaints', complaintParty, c.care.listComplaints);
  r.patch('/complaints/:id', complaintParty, uuidParam('id'), c.care.actComplaint);
  r.get('/provider/review-replies', provider, c.care.listReviews);
  r.post('/provider/reviews/:id/reply', provider, uuidParam('id'), c.care.replyReview);
  r.get('/admin/overdue-bookings', admin, c.care.listOverdue);
  r.post('/admin/overdue-bookings/:id/decision', admin, uuidParam('id'), c.care.decideOverdue);
  r.get('/admin/reviews', admin, c.care.listReviews);
  r.post('/admin/reviews/:id/hide', admin, uuidParam('id'), c.care.hideReview);
  r.post('/provider/counter/lookup', provider, counterLimiter, c.care.lookup);
  r.post('/provider/counter/customers', provider, counterLimiter, c.care.createCustomer);
  r.post('/provider/counter/bookings', provider, c.care.counterBooking);
  r.get('/provider/source-report', provider, c.care.sourceReport);
  return r;
}

module.exports = { createRouter };
