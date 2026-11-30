/**
 * PetCare AI Hub - Admin Dashboard Service
 * Wraps all API calls for the admin dashboard: overview stats and RAG knowledge management.
 * Exposed as window.AdminDashboardService
 */
(function () {
  'use strict';

  const AdminDashboardService = {
    /**
     * GET /admin/overview
     * Returns { providers, facilitiesActive, vetsActive, customersActive, bookings, knowledge, rag }
     */
    overview() {
      return Api.get('/admin/overview');
    },

    /**
     * GET /admin/knowledge?page&limit&status
     * Returns { data: { docs: [...] }, meta } when withMeta: true
     * @param {{ page?: number, limit?: number, status?: string }} opts
     * @returns {Promise<{ data: { docs: Array }, meta: object }>}
     */
    listKnowledge({ page = 1, limit = 20, status } = {}) {
      const query = { page, limit };
      if (status) query.status = status;
      return Api.get('/admin/knowledge', query, { withMeta: true });
    },

    /**
     * GET /admin/knowledge/:slug
     * Returns { slug, title, reviewStatus, reviewedBy, reviewedAt, chunks, revision }
     * @param {string} slug
     */
    getKnowledge(slug) {
      return Api.get('/admin/knowledge/' + encodeURIComponent(slug));
    },

    /**
     * POST /admin/knowledge/:slug/approve|reject
     * @param {string} slug
     * @param {'approve'|'reject'} action
     * @param {string} revision - hex 64 from last getKnowledge call
     */
    review(slug, action, revision) {
      return Api.post('/admin/knowledge/' + encodeURIComponent(slug) + '/' + action, { revision });
    }
  };

  window.AdminDashboardService = AdminDashboardService;
})();
