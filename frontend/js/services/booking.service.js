/**
 * PetCare AI Hub - Booking Service
 * Bookings live in the database (/api/v1/bookings). A new booking is always "pending":
 * only the provider can confirm a slot.
 *
 * Exposed as window.BookingService
 */
(function () {
  'use strict';

  const STATUS = {
    pending: { label: 'Chờ xác nhận', badge: 'badge-warning' },
    confirmed: { label: 'Đã xác nhận', badge: 'badge-success' },
    completed: { label: 'Đã hoàn tất', badge: 'badge-mint' },
    cancelled: { label: 'Đã hủy', badge: 'badge-danger' },
    no_show: { label: 'Vắng mặt', badge: 'badge-danger' }
  };

  const BookingService = {
    STATUS,

    async list(params = {}) {
      if (!AuthService.isLoggedIn()) {
        return { items: [], meta: { page: 1, limit: 20, total: 0, totalPages: 1 } };
      }
      const { data, meta } = await Api.get('/bookings', params, { withMeta: true });
      const items = (data && data.items) || [];
      return {
        items,
        meta: meta || { page: 1, limit: 20, total: items.length, totalPages: 1 }
      };
    },

    /** Throws ApiError; `err.errors` may carry { time } for slot conflicts or { preferredVetId }. */
    create({ petId, serviceId, date, time, checkoutDate, stayHours, notes, preferredVetId, healthDeclaration, healthNotes }) {
      if (!date || !time) throw new Error('Vui lòng chọn ngày và giờ hẹn.');
      const body = { petId, serviceId, date, time, notes: String(notes || '').trim().slice(0, 500) };
      if (checkoutDate) body.checkoutDate = checkoutDate;
      if (stayHours) body.stayHours = Number(stayHours);
      if (preferredVetId) body.preferredVetId = preferredVetId; // chỉ gửi khi khách đã chọn bác sĩ
      if (healthDeclaration !== undefined) {
        body.healthDeclaration = Boolean(healthDeclaration);
        body.healthNotes = String(healthNotes || '').trim().slice(0, 500);
      }
      return Api.post('/bookings', body);
    },

    cancel(id, reason) {
      const body = reason ? { reason: String(reason).trim().slice(0, 300) } : {};
      return Api.patch('/bookings/' + encodeURIComponent(id) + '/cancel', body);
    }
  };

  window.BookingService = BookingService;
})();
