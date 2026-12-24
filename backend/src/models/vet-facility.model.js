'use strict';
const { T, lc, iso } = require('./db');
const { toYmdOrNull } = require('../utils/vet-license');

module.exports = (db) => ({
  async getFacilitySummary(providerId, runner = db) {
    const [r] = await runner.query(
      `SELECT ProviderId, Name, IsActive, IsSample
       FROM dbo.Providers WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    if (!r) return null;
    return {
      providerId: r.ProviderId,
      name: r.Name,
      isActive: Boolean(r.IsActive),
      isSample: Boolean(r.IsSample)
    };
  },

  async listByVet(vetId, runner = db) {
    const rows = await runner.query(
      `SELECT vf.ProviderId, p.Name AS ProviderName, p.IsActive, vf.Status, vf.RequestedAt, vf.DecidedAt,
              vf.WorkMode, vf.RequestedWorkMode,
              CASE WHEN u.ProviderId = vf.ProviderId THEN 1 ELSE 0 END AS IsPrimary
       FROM dbo.Vet_Facilities vf
       INNER JOIN dbo.Providers p ON p.ProviderId = vf.ProviderId
       INNER JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE vf.VetId = @vetId
       ORDER BY IsPrimary DESC, p.Name ASC, vf.ProviderId ASC`,
      { vetId: [T.guid, vetId] }
    );
    return rows.map((r) => ({
      providerId: r.ProviderId,
      providerName: r.ProviderName,
      status: r.Status,
      isPrimary: Boolean(r.IsPrimary),
      workMode: r.WorkMode || null,
      requestedWorkMode: r.RequestedWorkMode || 'shift',
      isActive: Boolean(r.IsActive),
      requestedAt: iso(r.RequestedAt),
      decidedAt: iso(r.DecidedAt)
    }));
  },

  /** Cơ sở mà bác sĩ đang làm việc (liên kết `active`), thứ tự ổn định: DecidedAt tăng dần rồi ProviderId. */
  async listActiveByVet(vetId, runner = db) {
    const rows = await runner.query(
      `SELECT vf.ProviderId, p.Name, p.IsActive, vf.WorkMode
       FROM dbo.Vet_Facilities vf
       INNER JOIN dbo.Providers p ON p.ProviderId = vf.ProviderId
       WHERE vf.VetId = @vetId AND vf.Status = 'active'
       ORDER BY vf.DecidedAt ASC, vf.ProviderId ASC`,
      { vetId: [T.guid, vetId] }
    );
    return rows.map((r) => ({
      providerId: r.ProviderId,
      name: r.Name,
      isActive: Boolean(r.IsActive),
      workMode: r.WorkMode || null
    }));
  },

  /** Tóm tắt liên kết theo cơ sở (kèm tên bác sĩ) để cơ sở xem giờ làm; null nếu không có liên kết. */
  async getLinkSummary(vetId, providerId, runner = db) {
    const [r] = await runner.query(
      `SELECT vf.VetId, u.FullName AS VetName, vf.Status
       FROM dbo.Vet_Facilities vf
       INNER JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE vf.VetId = @vetId AND vf.ProviderId = @providerId`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    if (!r) return null;
    return { vetId: lc(r.VetId), vetName: r.VetName, status: r.Status };
  },

  async getLink(vetId, providerId, runner = db) {
    const [r] = await runner.query(
      `SELECT vf.VetId, vf.ProviderId, vf.Status, vf.RequestedAt, vf.DecidedAt,
              vf.WorkMode, vf.RequestedWorkMode, vf.ScheduleCustom,
              CASE WHEN u.ProviderId = vf.ProviderId THEN 1 ELSE 0 END AS IsPrimary
       FROM dbo.Vet_Facilities vf
       INNER JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE vf.VetId = @vetId AND vf.ProviderId = @providerId`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    if (!r) return null;
    return {
      vetId: lc(r.VetId),
      providerId: r.ProviderId,
      status: r.Status,
      isPrimary: Boolean(r.IsPrimary),
      workMode: r.WorkMode || null,
      requestedWorkMode: r.RequestedWorkMode || 'shift',
      scheduleCustom: Boolean(r.ScheduleCustom),
      requestedAt: iso(r.RequestedAt),
      decidedAt: iso(r.DecidedAt)
    };
  },

  async countPendingByVet(vetId, runner = db) {
    const [r] = await runner.query(
      `SELECT COUNT(*) AS total
       FROM dbo.Vet_Facilities
       WHERE VetId = @vetId AND Status = 'pending'`,
      { vetId: [T.guid, vetId] }
    );
    return Number(r?.total || 0);
  },

  async listLinkedVetIds(providerId, runner = db) {
    const rows = await runner.query(
      `SELECT VetId FROM dbo.Vet_Facilities WHERE ProviderId = @providerId AND Status = 'active' ORDER BY VetId`,
      { providerId: [T.vstr(50), providerId] });
    return rows.map((r) => lc(r.VetId));
  },

  // Cả lịch được phân công lẫn lịch đang giữ chỗ bằng PreferredVetId; kể cả lịch quá ngày chưa xử lý.
  async hasFutureBookings(vetId, providerId, today, runner = db) {
    const [r] = await runner.query(
      `SELECT TOP 1 1 AS Found
       FROM dbo.Bookings
       WHERE COALESCE(VetId, PreferredVetId) = @vetId
         AND ProviderId = @providerId
         AND Status IN ('pending', 'confirmed')`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    return Boolean(r?.Found);
  },

  async upsertRequest(vetId, providerId, requestedWorkMode = 'shift', runner = db) {
    const [existing] = await runner.query(
      `SELECT Status FROM dbo.Vet_Facilities WHERE VetId = @vetId AND ProviderId = @providerId`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
    );
    const params = {
      vetId: [T.guid, vetId],
      providerId: [T.vstr(50), providerId],
      mode: [T.vstr(20), requestedWorkMode]
    };
    if (existing) {
      await runner.query(
        `UPDATE dbo.Vet_Facilities
         SET Status = 'pending', RequestedAt = SYSUTCDATETIME(), DecidedBy = NULL, DecidedAt = NULL,
             RequestedWorkMode = @mode, WorkMode = NULL
         WHERE VetId = @vetId AND ProviderId = @providerId`,
        params
      );
    } else {
      await runner.query(
        `INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, RequestedWorkMode)
         VALUES (@vetId, @providerId, 'pending', @mode)`,
        params
      );
    }
  },

  /**
   * Liên kết full_time của bác sĩ ở cơ sở KHÁC `exceptProviderId`: `active` có WorkMode='full_time'
   * hoặc `pending` xin full_time (RequestedWorkMode). Trả về mảng { providerId, status }.
   */
  async listFullTimeOther(vetId, exceptProviderId, runner = db) {
    const rows = await runner.query(
      `SELECT ProviderId, Status
       FROM dbo.Vet_Facilities
       WHERE VetId = @vetId AND ProviderId <> @providerId
         AND ((Status = 'active' AND WorkMode = 'full_time')
           OR (Status = 'pending' AND RequestedWorkMode = 'full_time'))`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), exceptProviderId] }
    );
    return rows.map((r) => ({ providerId: r.ProviderId, status: r.Status }));
  },

  /** Chỉ đổi cột WorkMode (đã chốt) của liên kết `active`; trả về true nếu có dòng được cập nhật. */
  async setWorkMode(vetId, providerId, workMode, runner = db) {
    const rows = await runner.query(
      `UPDATE dbo.Vet_Facilities
       SET WorkMode = @mode
       OUTPUT INSERTED.WorkMode
       WHERE VetId = @vetId AND ProviderId = @providerId AND Status = 'active'`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId], mode: [T.vstr(20), workMode] }
    );
    return rows.length > 0;
  },

  /** Đồng bộ "cơ sở nhà" trên tài khoản bác sĩ (Users.ProviderId); null = không có cơ sở nhà. */
  async setHomeProvider(vetId, providerId, runner = db) {
    await runner.query(
      `UPDATE dbo.Users SET ProviderId = @providerId WHERE UserId = @vetId AND Role = 'vet'`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId || null] }
    );
  },

  async insertActive(vetId, providerId, decidedBy, runner = db) {
    await runner.query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.Vet_Facilities WHERE VetId = @vetId AND ProviderId = @providerId)
       BEGIN
         INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedBy, DecidedAt, WorkMode, RequestedWorkMode, ScheduleCustom)
         VALUES (@vetId, @providerId, 'active', @decidedBy, SYSUTCDATETIME(), 'full_time', 'full_time', 0);
       END`,
      { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId], decidedBy: [T.guid, decidedBy || null] }
    );
  },

  async updateStatus(vetId, providerId, { from, to, decidedBy }, runner = db) {
    const rows = await runner.query(
      `UPDATE dbo.Vet_Facilities
       SET Status = @to, DecidedBy = @decidedBy, DecidedAt = SYSUTCDATETIME(),
           WorkMode = CASE WHEN @to = 'active' THEN WorkMode ELSE NULL END
       OUTPUT INSERTED.Status
       WHERE VetId = @vetId AND ProviderId = @providerId AND Status = @from`,
      {
        vetId: [T.guid, vetId],
        providerId: [T.vstr(50), providerId],
        from: [T.vstr(10), from],
        to: [T.vstr(10), to],
        decidedBy: [T.guid, decidedBy || null]
      }
    );
    return rows.length > 0;
  },

  async listByProvider(providerId, { status, offset = 0, limit = 20 } = {}, runner = db) {
    const where = ['vf.ProviderId = @providerId'];
    const params = { providerId: [T.vstr(50), providerId] };
    if (status) {
      where.push('vf.Status = @status');
      params.status = [T.vstr(10), status];
    }
    const [countRow] = await runner.query(
      `SELECT COUNT(*) AS total
       FROM dbo.Vet_Facilities vf
       WHERE ${where.join(' AND ')}`,
      params
    );
    const rows = await runner.query(
      `SELECT vf.VetId, u.FullName AS VetName, vf.Status, vf.RequestedAt, vf.DecidedAt,
              u.OrgLicenseNo, u.OrgLicenseExpiresOn, u.OrgArea, u.Email, u.Phone,
              u.Specialty, u.Qualifications, u.ExperienceYears, u.Bio,
              vf.WorkMode, vf.RequestedWorkMode,
              CASE WHEN u.ProviderId = vf.ProviderId THEN 1 ELSE 0 END AS IsPrimary
       FROM dbo.Vet_Facilities vf
       INNER JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE ${where.join(' AND ')}
       ORDER BY vf.RequestedAt DESC, u.FullName ASC, vf.VetId ASC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...params, offset: [T.int, offset], limit: [T.int, limit] }
    );
    return {
      rows: rows.map((r) => ({
        vetId: lc(r.VetId),
        vetName: r.VetName,
        status: r.Status,
        requestedAt: iso(r.RequestedAt),
        decidedAt: iso(r.DecidedAt),
        isPrimary: Boolean(r.IsPrimary),
        workMode: r.WorkMode || null,
        requestedWorkMode: r.RequestedWorkMode || 'shift',
        // Cơ sở cần số CCHN/khu vực để thẩm định yêu cầu (mọi trạng thái).
        licenseNo: r.OrgLicenseNo || null,
        licenseExpiresOn: toYmdOrNull(r.OrgLicenseExpiresOn),
        area: r.OrgArea || null,
        specialty: r.Specialty || null,
        qualifications: r.Qualifications || null,
        experienceYears: r.ExperienceYears !== undefined && r.ExperienceYears !== null ? Number(r.ExperienceYears) : null,
        bio: r.Bio || null,
        // Liên hệ chỉ mở khi liên kết đã `active`; trạng thái khác luôn null.
        email: r.Status === 'active' ? (r.Email || null) : null,
        phone: r.Status === 'active' ? (r.Phone || null) : null
      })),
      total: Number(countRow?.total || 0)
    };
  }
});
