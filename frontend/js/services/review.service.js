(function () {
  'use strict';

  const Api = window.Api;

  window.ReviewService = {
    submit(bookingId, body) {
      return Api.post(`/bookings/${encodeURIComponent(bookingId)}/review`, body);
    },

    listForProvider(providerId, { page = 1, limit = 5 } = {}) {
      return Api.get(`/providers/${encodeURIComponent(providerId)}/reviews`, {
        query: { page, limit },
        auth: false,
        withMeta: true,
      });
    },

    listMine({ page = 1, limit = 10 } = {}) {
      return Api.get('/provider/reviews', {
        query: { page, limit },
        withMeta: true,
      });
    },
  };
})();
