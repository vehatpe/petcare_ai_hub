(function () {
  'use strict';

  const Api = window.Api;

  // Api.get(path, query, opts): tham số thứ hai là QUERY, thứ ba là tùy chọn (withMeta, auth).
  // withMeta: true -> { data: { summary, items }, meta }.
  window.ReviewService = {
    submit(bookingId, body) {
      return Api.post(`/bookings/${encodeURIComponent(bookingId)}/review`, body);
    },

    listForProvider(providerId, { page = 1, limit = 5 } = {}) {
      return Api.get(`/providers/${encodeURIComponent(providerId)}/reviews`, { page, limit }, {
        auth: false,
        withMeta: true
      });
    },

    listMine({ page = 1, limit = 10 } = {}) {
      return Api.get('/provider/reviews', { page, limit }, { withMeta: true });
    }
  };
})();
