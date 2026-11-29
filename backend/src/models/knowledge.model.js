'use strict';
const { T, lc, iso } = require('./db');
const { buildMeta } = require('../utils/pagination');
const { computeRevision } = require('../utils/compute-revision');

const VALID_REVIEW_STATUSES = ['pending-veterinary-review', 'approved', 'rejected'];

/** Tính reviewStatus tổng hợp cho một doc từ danh sách trạng thái chunk */
function docReviewStatus(statuses) {
  const unique = [...new Set(statuses)];
  if (unique.length === 1) return unique[0];
  return 'mixed';
}

module.exports = (db) => ({
  /** Dùng bởi ai-rag.service: trả đủ embedding để tính cosine similarity */
  async listChunks() {
    const rows = await db.query(
      `SELECT ChunkId, DocSlug, DocTitle, ChunkIndex, Content, EmbeddingJson, ReviewStatus FROM dbo.Knowledge_Chunks ORDER BY DocSlug, ChunkIndex`);
    const out = [];
    for (const r of rows) {
      let embedding;
      try { embedding = JSON.parse(r.EmbeddingJson); } catch (_) { continue; }
      if (!Array.isArray(embedding)) continue;
      out.push({ chunkId: r.ChunkId, docSlug: r.DocSlug, docTitle: r.DocTitle, chunkIndex: r.ChunkIndex, content: r.Content, embedding, reviewStatus: r.ReviewStatus });
    }
    return out;
  },

  /** Danh sách tài liệu (gom nhóm theo DocSlug) với phân trang và lọc theo trạng thái */
  async listDocs({ page = 1, limit = 20, status } = {}) {
    const p = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    const off = (p - 1) * lim;

    const params = { limit: [T.int, lim], offset: [T.int, off] };
    let havingClause = '';

    if (status && VALID_REVIEW_STATUSES.includes(status)) {
      havingClause = `HAVING COUNT(DISTINCT kc.ReviewStatus) = 1 AND MIN(kc.ReviewStatus) = @filterStatus`;
      params.filterStatus = [T.vstr(30), status];
    } else if (status === 'mixed') {
      havingClause = `HAVING COUNT(DISTINCT kc.ReviewStatus) > 1`;
    }

    const countSql = `
      SELECT COUNT(*) AS total FROM (
        SELECT kc.DocSlug
        FROM dbo.Knowledge_Chunks kc
        GROUP BY kc.DocSlug
        ${havingClause}
      ) sub
    `;
    const [countRow] = await db.query(countSql, params);
    const total = countRow ? Number(countRow.total) : 0;

    // Lấy summary mỗi doc
    const dataSql = `
      SELECT
        kc.DocSlug,
        MIN(kc.DocTitle) AS DocTitle,
        COUNT(*) AS ChunkCount,
        SUM(LEN(kc.Content)) AS CharCount,
        COUNT(DISTINCT kc.ReviewStatus) AS StatusCount,
        MIN(kc.ReviewStatus) AS MinStatus,
        MAX(kc.ReviewedAt) AS ReviewedAt,
        MAX(CONVERT(NVARCHAR(36), kc.ReviewedBy)) AS MaxReviewedBy
      FROM dbo.Knowledge_Chunks kc
      GROUP BY kc.DocSlug
      ${havingClause}
      ORDER BY MIN(kc.DocTitle), kc.DocSlug
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `;
    const rows = await db.query(dataSql, params);

    // Lấy FullName của reviewer mới nhất cho các slug có reviewer
    const reviewerMap = {};
    const slugsNeedReviewer = rows.filter((r) => r.MaxReviewedBy).map((r) => r.DocSlug);
    if (slugsNeedReviewer.length) {
      // Với mỗi slug, lấy reviewer của dòng có ReviewedAt = MAX(ReviewedAt)
      const rvRows = await db.query(
        `SELECT DISTINCT kc.DocSlug, CONVERT(NVARCHAR(36), kc.ReviewedBy) AS ReviewedBy, u.FullName
         FROM dbo.Knowledge_Chunks kc
         INNER JOIN dbo.Users u ON u.UserId = kc.ReviewedBy
         WHERE kc.ReviewedBy IS NOT NULL
           AND kc.ReviewedAt = (
             SELECT MAX(kc2.ReviewedAt)
             FROM dbo.Knowledge_Chunks kc2
             WHERE kc2.DocSlug = kc.DocSlug AND kc2.ReviewedBy IS NOT NULL
           )`,
        {}
      );
      for (const rr of rvRows) {
        if (!reviewerMap[rr.DocSlug]) {
          reviewerMap[rr.DocSlug] = { id: lc(rr.ReviewedBy), name: rr.FullName || null };
        }
      }
    }

    const docs = rows.map((r) => ({
      slug: r.DocSlug,
      title: r.DocTitle,
      chunkCount: Number(r.ChunkCount),
      charCount: Number(r.CharCount),
      reviewStatus: Number(r.StatusCount) > 1 ? 'mixed' : (r.MinStatus || 'pending-veterinary-review'),
      reviewedBy: reviewerMap[r.DocSlug] || null,
      reviewedAt: iso(r.ReviewedAt) || null
    }));

    return { docs, meta: buildMeta({ page: p, limit: lim, total }) };
  },

  /** Chi tiết một tài liệu (kèm danh sách chunk không có embedding và revision) */
  async getDoc(slug) {
    const rows = await db.query(
      `SELECT kc.ChunkIndex, kc.Content, kc.ReviewStatus,
              CONVERT(NVARCHAR(36), kc.ReviewedBy) AS ReviewedBy,
              kc.ReviewedAt,
              u.FullName AS ReviewedByName,
              kc.DocTitle
       FROM dbo.Knowledge_Chunks kc
       LEFT JOIN dbo.Users u ON u.UserId = kc.ReviewedBy
       WHERE kc.DocSlug = @slug
       ORDER BY kc.ChunkIndex`,
      { slug: [T.vstr(100), slug] }
    );
    if (!rows.length) return null;

    const statuses = rows.map((r) => r.ReviewStatus);
    // Người duyệt mới nhất (theo ReviewedAt)
    const withReviewer = rows.filter((r) => r.ReviewedBy).sort((a, b) => {
      const ta = a.ReviewedAt ? new Date(a.ReviewedAt).getTime() : 0;
      const tb = b.ReviewedAt ? new Date(b.ReviewedAt).getTime() : 0;
      return tb - ta;
    });
    const reviewerRow = withReviewer[0] || null;

    const chunks = rows.map((r) => ({ index: r.ChunkIndex, content: r.Content }));
    const revision = computeRevision(
      rows[0].DocTitle,
      rows.map((r) => ({ chunkIndex: r.ChunkIndex, content: r.Content }))
    );

    return {
      slug,
      title: rows[0].DocTitle,
      reviewStatus: docReviewStatus(statuses),
      reviewedBy: reviewerRow ? { id: lc(reviewerRow.ReviewedBy), name: reviewerRow.ReviewedByName || null } : null,
      reviewedAt: reviewerRow ? (iso(reviewerRow.ReviewedAt) || null) : null,
      chunks,
      revision
    };
  },

  /** Dùng bởi ingest-knowledge.js để kiểm tra trước khi embed */
  async findDoc(slug) {
    const rows = await db.query(
      `SELECT ChunkIndex, Content, ReviewStatus, DocTitle
       FROM dbo.Knowledge_Chunks
       WHERE DocSlug = @slug
       ORDER BY ChunkIndex`,
      { slug: [T.vstr(100), slug] }
    );
    if (!rows.length) return null;
    return {
      docTitle: rows[0].DocTitle,
      reviewStatus: docReviewStatus(rows.map((r) => r.ReviewStatus)),
      chunks: rows.map((r) => ({ chunkIndex: r.ChunkIndex, content: r.Content }))
    };
  },

  /**
   * Thay thế toàn bộ chunk của một tài liệu trong 1 transaction.
   * - Nếu nội dung không đổi: chỉ cập nhật embedding/title, GIỮ trạng thái duyệt.
   * - Nếu có đổi: DELETE + INSERT với ReviewedBy/At = NULL.
   * Trả { outcome: 'inserted' | 'updated' | 'unchanged' }
   */
  async replaceDoc({ docSlug, docTitle, reviewStatus }, chunks) {
    return db.transaction(async (tx) => {
      // Đọc chunk cũ với lock để tránh đua với review
      const existing = await tx.query(
        `SELECT ChunkIndex, Content, ReviewStatus, ReviewedBy, ReviewedAt
         FROM dbo.Knowledge_Chunks WITH (UPDLOCK, HOLDLOCK)
         WHERE DocSlug = @slug
         ORDER BY ChunkIndex`,
        { slug: [T.vstr(100), docSlug] }
      );

      const isNew = existing.length === 0;

      // So sánh nội dung
      let contentChanged = isNew || existing.length !== chunks.length;
      if (!contentChanged) {
        const sortedNew = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
        for (let i = 0; i < existing.length; i++) {
          if (existing[i].ChunkIndex !== sortedNew[i].chunkIndex || existing[i].Content !== sortedNew[i].content) {
            contentChanged = true;
            break;
          }
        }
      }

      if (!contentChanged) {
        // Chỉ cập nhật embedding và title, GIỮ trạng thái duyệt
        for (const c of chunks) {
          await tx.query(
            `UPDATE dbo.Knowledge_Chunks SET EmbeddingJson = @emb, DocTitle = @title
             WHERE DocSlug = @slug AND ChunkIndex = @idx`,
            {
              slug: [T.vstr(100), docSlug],
              title: [T.str(200), docTitle],
              idx: [T.int, c.chunkIndex],
              emb: [T.max, JSON.stringify(c.embedding)]
            }
          );
        }
        return { outcome: 'unchanged' };
      }

      // Nội dung đổi: DELETE + INSERT
      await tx.query(`DELETE FROM dbo.Knowledge_Chunks WHERE DocSlug = @slug`, { slug: [T.vstr(100), docSlug] });
      for (const c of chunks) {
        await tx.query(
          `INSERT INTO dbo.Knowledge_Chunks (DocSlug, DocTitle, ChunkIndex, Content, EmbeddingJson, ReviewStatus, ReviewedBy, ReviewedAt)
           VALUES (@slug, @title, @idx, @content, @emb, @review, NULL, NULL)`,
          {
            slug: [T.vstr(100), docSlug],
            title: [T.str(200), docTitle],
            idx: [T.int, c.chunkIndex],
            content: [T.max, c.content],
            emb: [T.max, JSON.stringify(c.embedding)],
            review: [T.vstr(30), reviewStatus]
          }
        );
      }
      return { outcome: isNew ? 'inserted' : 'updated' };
    });
  },

  /**
   * Duyệt hoặc từ chối tài liệu (toàn bộ chunk cùng DocSlug).
   * Phải nhận tx (runner) đã mở từ caller (models.knowledge.transaction).
   * Trả { outcome: 'ok' | 'stale' | 'not_found' | 'unchanged', chunks?, from? }
   */
  async reviewDoc(tx, { slug, status, reviewerId, at, expectedRevision }) {
    const rows = await tx.query(
      `SELECT ChunkIndex, Content, ReviewStatus, DocTitle
       FROM dbo.Knowledge_Chunks WITH (UPDLOCK, HOLDLOCK)
       WHERE DocSlug = @slug
       ORDER BY ChunkIndex`,
      { slug: [T.vstr(100), slug] }
    );

    if (!rows.length) return { outcome: 'not_found' };

    // Tính lại revision trong transaction
    const actualRevision = computeRevision(
      rows[0].DocTitle,
      rows.map((r) => ({ chunkIndex: r.ChunkIndex, content: r.Content }))
    );
    if (actualRevision !== expectedRevision) return { outcome: 'stale' };

    // Kiểm tra đã ở trạng thái đó chưa
    const statuses = [...new Set(rows.map((r) => r.ReviewStatus))];
    if (statuses.length === 1 && statuses[0] === status) return { outcome: 'unchanged' };

    const from = statuses.length === 1 ? statuses[0] : 'mixed';

    await tx.query(
      `UPDATE dbo.Knowledge_Chunks
       SET ReviewStatus = @status, ReviewedBy = @reviewerId, ReviewedAt = @at
       WHERE DocSlug = @slug`,
      {
        slug: [T.vstr(100), slug],
        status: [T.vstr(30), status],
        reviewerId: [T.guid, reviewerId],
        at: [T.dt, at]
      }
    );

    return { outcome: 'ok', chunks: rows.length, from };
  },

  /** Delegate transaction lên db.transaction */
  async transaction(work) {
    return db.transaction(work);
  }
});
