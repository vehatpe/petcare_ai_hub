'use strict';
const { T, lc, iso } = require('./db');
const { DOC_TYPES } = require('../utils/vet-documents');

const ORDER = new Map(DOC_TYPES.map((t, i) => [t, i]));
const byType = (a, b) => (ORDER.get(a.type) ?? 99) - (ORDER.get(b.type) ?? 99);

/**
 * dbo.Vet_Documents — chỉ chứa T-SQL. Mọi DTO trả ra ngoài model này CHỈ có { type, updatedAt }:
 * `FileKey`/`Mime` chỉ đi qua `getRef` (cho service đọc tệp), không bao giờ vào DTO công khai.
 * `runner` mặc định là pool; truyền `tx` để chạy trong transaction của service.
 */
module.exports = (db) => ({
  /** Các loại tệp bác sĩ đã có (không lộ khóa tệp). */
  async listTypesByVet(vetId, runner = db) {
    const rows = await runner.query(
      `SELECT DocType, UploadedAt FROM dbo.Vet_Documents WHERE VetId = @vetId`,
      { vetId: [T.guid, vetId] }
    );
    return rows.map((r) => ({ type: r.DocType, updatedAt: iso(r.UploadedAt) })).sort(byType);
  },

  /**
   * MỘT truy vấn cho nhiều bác sĩ (không N+1). `types` giới hạn loại được trả (vd. chỉ loại cơ sở được xem).
   * @returns {Promise<Map<string, Array<{type:string, updatedAt:string}>>>}
   */
  async listTypesByVets(vetIds, types = DOC_TYPES, runner = db) {
    const out = new Map();
    const ids = [...new Set((vetIds || []).filter(Boolean))];
    if (!ids.length || !types.length) return out;
    const params = {};
    const idParams = ids.map((id, i) => { params[`v${i}`] = [T.guid, id]; return `@v${i}`; });
    const typeParams = types.map((t, i) => { params[`t${i}`] = [T.vstr(20), t]; return `@t${i}`; });
    const rows = await runner.query(
      `SELECT VetId, DocType, UploadedAt
       FROM dbo.Vet_Documents
       WHERE VetId IN (${idParams.join(', ')}) AND DocType IN (${typeParams.join(', ')})`,
      params
    );
    for (const r of rows) {
      const k = lc(r.VetId);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push({ type: r.DocType, updatedAt: iso(r.UploadedAt) });
    }
    for (const list of out.values()) list.sort(byType);
    return out;
  },

  /** Tham chiếu tệp để ĐỌC nội dung (chỉ service dùng, không đưa vào DTO). */
  async getRef(vetId, type, runner = db) {
    const [r] = await runner.query(
      `SELECT FileKey, Mime, UploadedAt FROM dbo.Vet_Documents WHERE VetId = @vetId AND DocType = @type`,
      { vetId: [T.guid, vetId], type: [T.vstr(20), type] }
    );
    if (!r) return null;
    return { key: r.FileKey, mime: r.Mime, updatedAt: iso(r.UploadedAt) };
  },

  /**
   * Khóa dòng bác sĩ (UPDLOCK) và đọc trạng thái cần cho quy tắc tệp: serialize với `Users.updateProfile`
   * (cũng UPDLOCK) để yêu cầu gia hạn và xóa tệp gia hạn không chạy đua nhau.
   */
  async lockVet(tx, vetId) {
    const [r] = await tx.query(
      `SELECT Role, Status, PendingLicenseExpiresOn FROM dbo.Users WITH (UPDLOCK) WHERE UserId = @vetId`,
      { vetId: [T.guid, vetId] }
    );
    if (!r) return null;
    return {
      role: r.Role,
      status: r.Status,
      pendingLicenseExpiresOn: r.PendingLicenseExpiresOn ? iso(r.PendingLicenseExpiresOn) : null
    };
  },

  /** Thêm hoặc thay tệp của (bác sĩ, loại). Trả về khóa tệp cũ (nếu có) để service xóa SAU commit. */
  async upsert(tx, vetId, type, { key, mime, at }) {
    const [prev] = await tx.query(
      `SELECT FileKey FROM dbo.Vet_Documents WITH (UPDLOCK, HOLDLOCK) WHERE VetId = @vetId AND DocType = @type`,
      { vetId: [T.guid, vetId], type: [T.vstr(20), type] }
    );
    const params = {
      vetId: [T.guid, vetId],
      type: [T.vstr(20), type],
      key: [T.vstr(200), key],
      mime: [T.vstr(40), mime],
      at: [T.dt, at]
    };
    if (prev) {
      await tx.query(
        `UPDATE dbo.Vet_Documents SET FileKey = @key, Mime = @mime, UploadedAt = @at
         WHERE VetId = @vetId AND DocType = @type`,
        params
      );
    } else {
      await tx.query(
        `INSERT INTO dbo.Vet_Documents (VetId, DocType, FileKey, Mime, UploadedAt)
         VALUES (@vetId, @type, @key, @mime, @at)`,
        params
      );
    }
    return prev ? { key: prev.FileKey } : null;
  },

  /** Xóa dòng (bác sĩ, loại); trả về khóa tệp đã xóa hoặc null nếu không có. */
  async remove(tx, vetId, type) {
    const rows = await tx.query(
      `DELETE FROM dbo.Vet_Documents OUTPUT DELETED.FileKey WHERE VetId = @vetId AND DocType = @type`,
      { vetId: [T.guid, vetId], type: [T.vstr(20), type] }
    );
    return rows.length ? { key: rows[0].FileKey } : null;
  },

  /** Xóa mọi dòng của bác sĩ; trả về các khóa tệp để dọn tệp (best-effort sau commit). */
  async removeAll(vetId, runner = db) {
    const rows = await runner.query(
      `DELETE FROM dbo.Vet_Documents OUTPUT DELETED.FileKey WHERE VetId = @vetId`,
      { vetId: [T.guid, vetId] }
    );
    return rows.map((r) => r.FileKey);
  }
});
