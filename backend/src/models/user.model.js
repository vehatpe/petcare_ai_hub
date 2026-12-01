'use strict';
const { T, lc, iso, isUniqueViolation } = require('./db');
const { DuplicateError } = require('../utils/errors');

/**
 * Cột đọc người dùng (có tiền tố u.). Sau khi provider được duyệt, dbo.Providers là nguồn sự thật của
 * tên/loại hình/khu vực cơ sở; Users.Org* chỉ là ảnh chụp lúc đăng ký. Chỉ ÁP DỤNG cho vai trò provider
 * (vet cũng có ProviderId nhưng tên cơ sở không phải thuộc tính của tài khoản vet).
 * Alias OrgName/OrgType/OrgArea giữ đúng tên cột mà `map` đọc — không có cột Org* nào khác trong SELECT.
 */
const COLS = `u.UserId, u.Role, u.Status, u.FullName, u.Email, u.Phone, u.PasswordHash,
  CASE WHEN u.Role = 'provider' THEN COALESCE(p.Name, u.OrgName) ELSE u.OrgName END AS OrgName,
  CASE WHEN u.Role = 'provider' THEN COALESCE(p.Type, u.OrgType) ELSE u.OrgType END AS OrgType,
  u.CreatedAt, u.ProviderId,
  CASE WHEN u.Role = 'provider' THEN COALESCE(p.Area, u.OrgArea) ELSE u.OrgArea END AS OrgArea,
  u.ApprovedBy, u.ApprovedAt, u.MustChangePassword, u.RejectReason, u.TokenVersion, u.OrgLicenseNo, u.OrgTaxCode,
  u.AvatarUrl, u.AvatarPublicId`;
const FROM_USERS = 'FROM dbo.Users u LEFT JOIN dbo.Providers p ON p.ProviderId = u.ProviderId';
const map = (r) => r && ({
  id: lc(r.UserId), role: r.Role, status: r.Status, fullName: r.FullName, email: r.Email, phone: r.Phone,
  passwordHash: r.PasswordHash, orgName: r.OrgName, orgType: r.OrgType, createdAt: iso(r.CreatedAt),
  providerId: r.ProviderId || null, orgArea: r.OrgArea || null,
  approvedBy: lc(r.ApprovedBy), approvedAt: iso(r.ApprovedAt),
  mustChangePassword: Boolean(r.MustChangePassword), rejectReason: r.RejectReason || null,
  tokenVersion: r.TokenVersion !== undefined && r.TokenVersion !== null ? Number(r.TokenVersion) : 0,
  orgLicenseNo: r.OrgLicenseNo || null, orgTaxCode: r.OrgTaxCode || null,
  avatarUrl: r.AvatarUrl || null, avatarPublicId: r.AvatarPublicId || null
});

module.exports = (db) => ({
  async create(u, runner = db) {
    try {
      await runner.query(
        `INSERT INTO dbo.Users (UserId, Role, Status, FullName, Email, Phone, PasswordHash, OrgName, OrgType, ProviderId, OrgArea, ApprovedBy, ApprovedAt, MustChangePassword, RejectReason, OrgLicenseNo, OrgTaxCode)
         VALUES (@id, @role, @status, @fullName, @email, @phone, @hash, @orgName, @orgType, @providerId, @orgArea, @approvedBy, @approvedAt, @mustChangePassword, @rejectReason, @orgLicenseNo, @orgTaxCode)`,
        {
          id: [T.guid, u.id], role: [T.vstr(10), u.role], status: [T.vstr(10), u.status], fullName: [T.str(100), u.fullName],
          email: [T.str(254), u.email], phone: [T.vstr(15), u.phone], hash: [T.vstr(100), u.passwordHash],
          orgName: [T.str(150), u.orgName], orgType: [T.vstr(10), u.orgType],
          providerId: [T.vstr(50), u.providerId || null], orgArea: [T.str(100), u.orgArea || null],
          approvedBy: [T.guid, u.approvedBy || null], approvedAt: [T.dt, u.approvedAt || null],
          mustChangePassword: [T.bool, u.mustChangePassword ? 1 : 0], rejectReason: [T.str(200), u.rejectReason || null],
          orgLicenseNo: [T.str(50), u.orgLicenseNo || null], orgTaxCode: [T.vstr(20), u.orgTaxCode || null]
        }
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw new DuplicateError(/Phone/i.test(e.message) ? 'phone' : 'email');
      throw e;
    }
    return u;
  },
  async findByEmail(email) {
    return map((await db.query(`SELECT ${COLS} ${FROM_USERS} WHERE u.Email = @email`, { email: [T.str(254), email] }))[0]);
  },
  async findByPhone(phone) {
    return map((await db.query(`SELECT ${COLS} ${FROM_USERS} WHERE u.Phone = @phone`, { phone: [T.vstr(15), phone] }))[0]);
  },
  async findById(id) {
    return map((await db.query(`SELECT ${COLS} ${FROM_USERS} WHERE u.UserId = @id`, { id: [T.guid, id] }))[0]);
  },
  async updatePassword(userId, passwordHash, mustChangePassword = false) {
    await db.query(
      `UPDATE dbo.Users
       SET PasswordHash = @hash, MustChangePassword = @mustChangePassword, TokenVersion = TokenVersion + 1
       WHERE UserId = @id`,
      {
        id: [T.guid, userId],
        hash: [T.vstr(100), passwordHash],
        mustChangePassword: [T.bool, mustChangePassword ? 1 : 0]
      }
    );
  },
  /**
   * Cập nhật họ tên / SĐT của chính người dùng trong transaction đã mở.
   * Đọc giá trị hiện tại bằng UPDLOCK để so sánh "không đổi" → không UPDATE.
   * Trả null nếu không có tài khoản, hoặc { changed, fields } (fields = tên trường thực sự đổi).
   * SĐT trùng (UX_Users_Phone, kể cả khi đua nhau) → DuplicateError('phone').
   */
  async updateProfile(tx, userId, { fullName, phone } = {}) {
    const rows = await tx.query(
      `SELECT FullName, Phone FROM dbo.Users WITH (UPDLOCK) WHERE UserId = @id`,
      { id: [T.guid, userId] }
    );
    if (!rows.length) return null;
    const current = rows[0];

    const sets = [];
    const fields = [];
    const params = { id: [T.guid, userId] };
    if (fullName !== undefined && fullName !== current.FullName) {
      sets.push('FullName = @fullName');
      params.fullName = [T.str(100), fullName];
      fields.push('fullName');
    }
    if (phone !== undefined && phone !== current.Phone) {
      sets.push('Phone = @phone');
      params.phone = [T.vstr(15), phone];
      fields.push('phone');
    }
    if (!sets.length) return { changed: false, fields: [] };

    try {
      await tx.exec(`UPDATE dbo.Users SET ${sets.join(', ')} WHERE UserId = @id`, params);
    } catch (e) {
      if (isUniqueViolation(e)) throw new DuplicateError('phone');
      throw e;
    }
    return { changed: true, fields };
  },
  async setAvatar(tx, userId, { url, publicId }) {
    const rows = await tx.query(
      `SELECT AvatarPublicId FROM dbo.Users WITH (UPDLOCK) WHERE UserId = @id`,
      { id: [T.guid, userId] }
    );
    if (!rows.length) return null;
    await tx.exec(
      `UPDATE dbo.Users SET AvatarUrl = @url, AvatarPublicId = @publicId WHERE UserId = @id`,
      { id: [T.guid, userId], url: [T.str(500), url], publicId: [T.str(200), publicId] }
    );
    return { previousPublicId: rows[0].AvatarPublicId || null };
  },
  async clearAvatar(tx, userId) {
    const rows = await tx.query(
      `SELECT AvatarPublicId FROM dbo.Users WITH (UPDLOCK) WHERE UserId = @id`,
      { id: [T.guid, userId] }
    );
    if (!rows.length) return null;
    await tx.exec(
      `UPDATE dbo.Users SET AvatarUrl = NULL, AvatarPublicId = NULL WHERE UserId = @id`,
      { id: [T.guid, userId] }
    );
    return { previousPublicId: rows[0].AvatarPublicId || null };
  }
});
