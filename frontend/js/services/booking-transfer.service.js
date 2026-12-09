/**
 * PetCare AI Hub - Booking transfer service (khách chuyển lịch sang chi nhánh khác cùng chuỗi)
 * Khả năng chuyển và danh sách chi nhánh/dịch vụ tương đương do máy chủ quyết định.
 *
 * Exposed as window.BookingTransferService
 */
(function () {
  'use strict';

  const base = (id) => '/bookings/' + encodeURIComponent(id);

  const BookingTransferService = {
    /** { transferable, reason, transferCount, maxTransfers, branches:[{providerId,name,area,services[]}] } */
    options(bookingId) {
      return Api.get(base(bookingId) + '/transfer-options');
    },

    /**
     * Body: { serviceId, date, time } (+ preferredVetId CHỈ khi khách đã chọn bác sĩ).
     * Trả DTO lịch của khách (đã đổi cơ sở/dịch vụ/giá/giờ, status 'pending', kèm `transfer`).
     * Throws ApiError: err.status, err.code, err.errors.
     */
    transfer(bookingId, { serviceId, date, time, preferredVetId }) {
      const body = { serviceId, date, time };
      if (preferredVetId) body.preferredVetId = preferredVetId;
      return Api.post(base(bookingId) + '/transfer-branch', body);
    }
  };

  window.BookingTransferService = BookingTransferService;
})();
