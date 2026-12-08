'use strict';
const { T, lc, iso, isUniqueViolation } = require('./db');

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const PURGE_BATCH = 1000;
const PURGE_MAX_ROUNDS = 1000;
const KNOWN_ROLES = ['customer', 'provider', 'vet', 'admin'];

const isUnique = (e) => isUniqueViolation(e) || isUniqueViolation(e && e.originalError);

function mapRow(r) {
  return {
    id: lc(r.NotificationId),
    type: r.Type,
    title: r.Title,
    body: r.Body ?? null,
    linkUrl: r.LinkUrl ?? null,
    entityType: r.EntityType ?? null,
    entityId: r.EntityId ?? null,
    isRead: Boolean(r.IsRead),
    readAt: r.ReadAt ? iso(r.ReadAt) : null,
    createdAt: iso(r.CreatedAt)
  };
}

/**
 * dbo.Notifications — chỉ chứa T-SQL. Mọi truy vấn dữ liệu riêng đều lọc theo UserId của chủ hộp thư.
 * `runner` (tham số `tx`) mặc định là pool; truyền `tx` để chạy trong transaction của nghiệp vụ gốc.
 */
module.exports = (db) => ({
  /**
   * Chèn một thông báo. Trùng (UserId, DedupeKey) KHÔNG ném lỗi: trả { inserted: false }.
   * Câu lệnh tự kiểm tra trùng bằng NOT EXISTS để không phát sinh lỗi 2601/2627 trong trường hợp thường gặp;
   * khi hai yêu cầu đua nhau, lỗi unique còn lại vẫn bị nuốt (ở mức câu lệnh, không hỏng transaction).
   * @param {{id?:string, userId:string, type:string, title:string, body?:string|null, linkUrl?:string|null, entityType?:string|null, entityId?:string|null, dedupeKey?:string|null, createdAt?:Date|string|null}} row
   * @returns {Promise<{inserted:boolean, id?:string}>}
   */
  async insert(row, tx) {
    const runner = tx || db;
    try {
      const rows = await runner.query(
        `INSERT INTO dbo.Notifications (NotificationId, UserId, Type, Title, Body, LinkUrl, EntityType, EntityId, DedupeKey, CreatedAt)
         OUTPUT INSERTED.NotificationId
         SELECT COALESCE(@id, NEWID()), @userId, @type, @title, @body, @linkUrl, @entityType, @entityId, @dedupeKey, COALESCE(@createdAt, SYSUTCDATETIME())
         WHERE @dedupeKey IS NULL
            OR NOT EXISTS (SELECT 1 FROM dbo.Notifications WHERE UserId = @userId AND DedupeKey = @dedupeKey)`,
        {
          id: [T.guid, row.id || null],
          userId: [T.guid, row.userId],
          type: [T.vstr(50), row.type],
          title: [T.str(200), row.title],
          body: [T.str(500), row.body ?? null],
          linkUrl: [T.vstr(300), row.linkUrl ?? null],
          entityType: [T.vstr(30), row.entityType ?? null],
          entityId: [T.vstr(50), row.entityId ?? null],
          dedupeKey: [T.vstr(120), row.dedupeKey ?? null],
          createdAt: [T.dt, row.createdAt ? new Date(row.createdAt) : null]
        }
      );
      return rows.length ? { inserted: true, id: lc(rows[0].NotificationId) } : { inserted: false };
    } catch (e) {
      if (isUnique(e)) return { inserted: false };
      throw e;
    }
  },

  /** Chèn lần lượt; trả số dòng thực sự được chèn (không tính dòng trùng). */
  async insertMany(rows, tx) {
    let n = 0;
    for (const row of rows || []) {
      const r = await this.insert(row, tx);
      if (r.inserted) n += 1;
    }
    return n;
  },

  /**
   * Danh sách thông báo của một người dùng, mới nhất trước, phân trang keyset theo (CreatedAt DESC, NotificationId DESC).
   * @param {string} userId
   * @param {{limit?:number, before?:{at:string,id:string}|null, unreadOnly?:boolean}} opts
   * @returns {Promise<{items:object[], nextCursor:{at:string,id:string}|null}>}
   */
  async listByUser(userId, { limit = DEFAULT_LIMIT, before = null, unreadOnly = false } = {}) {
    const take = Math.min(Math.max(Number.isInteger(limit) ? limit : DEFAULT_LIMIT, 1), MAX_LIMIT);
    const params = { userId: [T.guid, userId], take: [T.int, take + 1] };
    let where = 'UserId = @userId';
    if (unreadOnly) where += ' AND IsRead = 0';
    if (before) {
      where += ' AND (CreatedAt < @beforeAt OR (CreatedAt = @beforeAt AND NotificationId < @beforeId))';
      params.beforeAt = [T.dt, new Date(before.at)];
      params.beforeId = [T.guid, before.id];
    }
    const rows = await db.query(
      `SELECT TOP (@take) NotificationId, Type, Title, Body, LinkUrl, EntityType, EntityId, IsRead, ReadAt, CreatedAt
       FROM dbo.Notifications
       WHERE ${where}
       ORDER BY CreatedAt DESC, NotificationId DESC`,
      params
    );
    const hasMore = rows.length > take;
    const items = rows.slice(0, take).map(mapRow);
    const last = items[items.length - 1];
    return { items, nextCursor: hasMore && last ? { at: last.createdAt, id: last.id } : null };
  },

  async countUnread(userId) {
    const [r] = await db.query(
      'SELECT COUNT(*) AS n FROM dbo.Notifications WHERE UserId = @userId AND IsRead = 0',
      { userId: [T.guid, userId] }
    );
    return r ? Number(r.n) : 0;
  },

  /** Đánh dấu đã đọc MỘT thông báo của chính chủ. Trả số dòng ảnh hưởng (0 = không tồn tại hoặc của người khác). */
  async markRead(userId, notificationId, at = null) {
    const r = await db.exec(
      `UPDATE dbo.Notifications
       SET IsRead = 1, ReadAt = COALESCE(ReadAt, COALESCE(@at, SYSUTCDATETIME()))
       WHERE UserId = @userId AND NotificationId = @id`,
      { userId: [T.guid, userId], id: [T.guid, notificationId], at: [T.dt, at ? new Date(at) : null] }
    );
    return r.rowsAffected?.[0] || 0;
  },

  /** Đánh dấu đã đọc mọi thông báo chưa đọc của chính chủ. Trả số dòng ảnh hưởng. */
  async markAllRead(userId, at = null) {
    const r = await db.exec(
      `UPDATE dbo.Notifications
       SET IsRead = 1, ReadAt = COALESCE(@at, SYSUTCDATETIME())
       WHERE UserId = @userId AND IsRead = 0`,
      { userId: [T.guid, userId], at: [T.dt, at ? new Date(at) : null] }
    );
    return r.rowsAffected?.[0] || 0;
  },

  /**
   * Dọn thông báo cũ (chỉ script dọn gọi, KHÔNG tự động). Xóa theo lô để không giữ khóa lâu.
   * `readBefore`: xóa thông báo ĐÃ ĐỌC có CreatedAt cũ hơn mốc này (vd. 90 ngày);
   * `anyBefore`: xóa MỌI thông báo có CreatedAt cũ hơn mốc này (vd. 180 ngày). Trả tổng số dòng đã xóa.
   */
  async purgeOld({ readBefore = null, anyBefore = null } = {}) {
    if (!readBefore && !anyBefore) return 0;
    let total = 0;
    for (let round = 0; round < PURGE_MAX_ROUNDS; round += 1) {
      const r = await db.exec(
        `DELETE TOP (${PURGE_BATCH}) FROM dbo.Notifications
         WHERE (@readBefore IS NOT NULL AND IsRead = 1 AND CreatedAt < @readBefore)
            OR (@anyBefore IS NOT NULL AND CreatedAt < @anyBefore)`,
        {
          readBefore: [T.dt, readBefore ? new Date(readBefore) : null],
          anyBefore: [T.dt, anyBefore ? new Date(anyBefore) : null]
        }
      );
      const n = r.rowsAffected?.[0] || 0;
      total += n;
      if (n < PURGE_BATCH) break;
    }
    return total;
  },

  /** Giữ lại các id đang hoạt động (Status = 'active'); id không tồn tại hoặc bị khóa bị loại. Tối đa 100 id mỗi lần. */
  async filterActiveUserIds(userIds, tx) {
    const ids = [...new Set((userIds || []).filter(Boolean).map((v) => String(v).toLowerCase()))].slice(0, 100);
    if (!ids.length) return [];
    const params = {};
    const names = ids.map((id, i) => { params[`u${i}`] = [T.guid, id]; return `@u${i}`; });
    const rows = await (tx || db).query(
      `SELECT UserId FROM dbo.Users WHERE Status = 'active' AND UserId IN (${names.join(', ')})`,
      params
    );
    return rows.map((r) => lc(r.UserId));
  },

  /** Id user `provider` đang hoạt động của MỌI cơ sở có liên kết `active` với bác sĩ này (một truy vấn). */
  async listProviderUserIdsLinkedToVet(vetId, tx) {
    const rows = await (tx || db).query(
      `SELECT DISTINCT u.UserId
       FROM dbo.Vet_Facilities vf
       INNER JOIN dbo.Users u ON u.ProviderId = vf.ProviderId
       WHERE vf.VetId = @vetId AND vf.Status = 'active' AND u.Role = 'provider' AND u.Status = 'active'`,
      { vetId: [T.guid, vetId] }
    );
    return rows.map((r) => lc(r.UserId));
  },

  /** Id người dùng ĐANG HOẠT ĐỘNG (Status = 'active') theo vai trò. */
  async listUserIdsByRole(role, tx) {
    if (!KNOWN_ROLES.includes(role)) return [];
    const rows = await (tx || db).query(
      `SELECT UserId FROM dbo.Users WHERE Role = @role AND Status = 'active'`,
      { role: [T.vstr(20), role] }
    );
    return rows.map((r) => lc(r.UserId));
  },

  /**
   * Id người dùng đang hoạt động thuộc một cơ sở, lọc theo `roles`.
   * - provider (và vai trò khác không phải vet): `Users.ProviderId` = cơ sở.
   * - vet: liên kết `Vet_Facilities` ở trạng thái 'active' tới cơ sở (bác sĩ làm ở nhiều cơ sở/độc lập không dùng Users.ProviderId).
   */
  async listUserIdsByProvider(providerId, roles = ['provider'], tx) {
    const wanted = [...new Set((roles || []).filter((r) => KNOWN_ROLES.includes(r)))];
    if (!providerId || !wanted.length) return [];
    const params = { providerId: [T.vstr(50), providerId] };
    const roleParams = wanted.map((r, i) => { params[`r${i}`] = [T.vstr(20), r]; return `@r${i}`; });
    const rows = await (tx || db).query(
      `SELECT u.UserId
       FROM dbo.Users u
       WHERE u.Status = 'active'
         AND u.Role IN (${roleParams.join(', ')})
         AND (
           (u.Role <> 'vet' AND u.ProviderId = @providerId)
           OR (u.Role = 'vet' AND EXISTS (
                 SELECT 1 FROM dbo.Vet_Facilities vf
                 WHERE vf.VetId = u.UserId AND vf.ProviderId = @providerId AND vf.Status = 'active'))
         )`,
      params
    );
    return rows.map((r) => lc(r.UserId));
  }
});
