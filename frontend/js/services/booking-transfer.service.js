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
    slots(bookingId, date, checkoutDate = null, stayHours = null) {
      return Api.get(base(bookingId) + '/reschedule-slots', {
        date,
        ...(checkoutDate ? { checkoutDate } : {}),
        ...(stayHours ? { stayHours } : {})
      });
    },
    /** Báo giá trước khi chuyển: giá mới, đã trả, còn phải trả, cọc mới. */
    quote(bookingId, serviceId, units = 1) { return Api.get(base(bookingId) + '/transfer-quote', { serviceId, units }); },
    vets(bookingId,date) {return Api.get(base(bookingId)+'/reschedule-vets',{date});},
    options(bookingId, sameFacility = false) {
      return Api.get(base(bookingId) + (sameFacility ? '/reschedule-options' : '/transfer-options'));
    },

    /**
     * Body: { serviceId, date, time } (+ preferredVetId CHỈ khi khách đã chọn bác sĩ).
     * Trả DTO lịch của khách (đã đổi cơ sở/dịch vụ/giá/giờ, status 'pending', kèm `transfer`).
     * Throws ApiError: err.status, err.code, err.errors.
     */
    transfer(bookingId, { serviceId, date, time, preferredVetId, checkoutDate, stayHours }, sameFacility = false) {
      const body = { serviceId, date, time };
      if (checkoutDate) body.checkoutDate = checkoutDate;
      if (stayHours) body.stayHours = Number(stayHours);
      if (preferredVetId) body.preferredVetId = preferredVetId;
      return Api.post(base(bookingId) + (sameFacility ? '/reschedule' : '/transfer-branch'), body);
    }
  };

  window.BookingTransferService = BookingTransferService;
})();
