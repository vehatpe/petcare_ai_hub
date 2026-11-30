'use strict';
const { notFound, conflict, validation } = require('../utils/errors');
const { parsePagination } = require('../utils/pagination');

const VALID_REVIEW_STATUSES = ['pending-veterinary-review', 'approved', 'rejected'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;

/**
 * Service quản lý duyệt tài liệu tri thức RAG.
 * DI: { models, config, clock, aiRagService }
 */
function createKnowledgeReviewService({ models, config, clock = () => new Date(), aiRagService }) {
  return {
    /** Danh sách tài liệu với phân trang, lọc theo trạng thái */
    async listDocs(query = {}) {
      const { page, limit } = parsePagination(query);
      const status = query.status ? String(query.status).trim() : undefined;

      if (status !== undefined && status !== '' &&
          !VALID_REVIEW_STATUSES.includes(status) && status !== 'mixed') {
        throw validation(
          `Trạng thái lọc không hợp lệ. Giá trị cho phép: ${[...VALID_REVIEW_STATUSES, 'mixed'].join(', ')}.`,
          { status: 'Trạng thái lọc không hợp lệ.' }
        );
      }

      return models.knowledge.listDocs({ page, limit, status: status || undefined });
    },

    /** Chi tiết tài liệu kèm danh sách chunk và revision */
    async getDoc(slug) {
      if (!SLUG_RE.test(String(slug || ''))) throw notFound();
      const doc = await models.knowledge.getDoc(slug);
      if (!doc) throw notFound('Không tìm thấy tài liệu này.');
      return doc;
    },

    /**
     * Duyệt hoặc từ chối tài liệu.
     * @param {string} adminId - UUID của admin thực hiện
     * @param {string} slug    - DocSlug
     * @param {'approved'|'rejected'} status - Trạng thái mới
     * @param {object} body    - { revision: string }
     */
    async review(adminId, slug, status, body = {}) {
      // Validate slug
      if (!SLUG_RE.test(String(slug || ''))) throw notFound();

      // Validate revision
      const revision = body && typeof body.revision === 'string' ? body.revision.trim() : '';
      if (!/^[0-9a-f]{64}$/.test(revision)) {
        throw validation(
          'Thiếu hoặc sai định dạng revision. Hãy tải lại trang rồi duyệt.',
          { revision: 'revision phải là chuỗi hex 64 ký tự.' }
        );
      }

      const at = clock();

      let result;
      await models.knowledge.transaction(async (tx) => {
        result = await models.knowledge.reviewDoc(tx, {
          slug,
          status,
          reviewerId: adminId,
          at,
          expectedRevision: revision
        });

        if (result.outcome === 'not_found') throw notFound('Không tìm thấy tài liệu này.');

        if (result.outcome === 'stale') {
          throw conflict(
            'Tài liệu đã thay đổi từ lúc bạn mở. Hãy tải lại rồi duyệt.',
            null,
            'stale_revision'
          );
        }

        if (result.outcome === 'unchanged') {
          throw conflict(
            'Tài liệu đã ở trạng thái này.',
            null,
            'already_reviewed'
          );
        }

        // Ghi AuditLog trong cùng transaction
        await models.admin.logAudit(tx, {
          actorUserId: adminId,
          action: status === 'approved' ? 'knowledge_approved' : 'knowledge_rejected',
          targetType: 'knowledge',
          targetId: slug,
          detail: JSON.stringify({ chunks: result.chunks, from: result.from })
        });
      });

      // Vô hiệu cache sau khi transaction commit thành công
      try { aiRagService.invalidateCache(); } catch (_) { /* lỗi invalidate không làm hỏng request */ }

      return {
        slug,
        reviewStatus: status,
        chunks: result.chunks,
        reviewedAt: at.toISOString()
      };
    }
  };
}

module.exports = { createKnowledgeReviewService };
