(function () {
  'use strict';
  const Api = window.Api;

  const ProviderScheduleService = {
    get() {
      return Api.get('/provider/schedule');
    },
    update(body) {
      return Api.put('/provider/schedule', body);
    },
    addDayOff(body) {
      return Api.post('/provider/days-off', body);
    },
    removeDayOff(id) {
      return Api.del(`/provider/days-off/${encodeURIComponent(id)}`);
    }
  };

  window.ProviderScheduleService = ProviderScheduleService;
})();
