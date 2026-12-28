'use strict';
const { T, lc, iso, isUniqueViolation } = require('./db');
const { AppError, DuplicateError } = require('../utils/errors');
const { buildMeta } = require('../utils/pagination');
const { toYmdOrNull } = require('../utils/vet-license');

const USER_COLS = `u.UserId, u.Role, u.Status, u.FullName, u.Email, u.Phone, u.OrgName, u.OrgType, u.CreatedAt,
                   u.ProviderId, u.OrgArea, u.ApprovedBy, u.ApprovedAt, u.MustChangePassword, u.RejectReason,
                   u.OrgLicenseNo, u.OrgTaxCode, u.OrgLicenseExpiresOn, u.PendingLicenseExpiresOn,
                   u.PendingLicenseRequestedAt, u.Specialty, u.Qualifications, u.ExperienceYears, u.Bio,
                   p.LicenseNo AS ProvLicenseNo, p.TaxCode AS ProvTaxCode,
                   p.LicenseDocKey AS ProvLicenseDocKey, p.LicenseDocUpdatedAt AS ProvLicenseDocUpdatedAt,
                   p.Name AS ProvName, p.Area AS ProvArea, p.Type AS ProvType, p.Address AS ProvAddress,
                   p.Phone AS ProvPhone, p.Description AS ProvDescription, p.IsActive AS ProvIsActive,
                   p.UpdatedAt AS ProvUpdatedAt`;

/**
 * Nguồn sự thật của hồ sơ cơ sở là dbo.Providers (Users.Org* chỉ là ảnh chụp lúc đăng ký).
 * `joined` = dòng có JOIN Providers (listUsers). getUserForUpdate không JOIN nên không có cột Prov*.
 */
const mapUser = (r) => {
  if (!r) return null;
  const isProv = r.Role === 'provider';
  const joined = isProv && Boolean(r.ProviderId) && r.ProvIsActive !== undefined;
  let licenseNo;
  let taxCode;

  if (r.Role === 'vet') {
    licenseNo = r.OrgLicenseNo || null; // chỉ admin gọi mapUser này
  }

  if (isProv) {
    if (r.ProviderId) {
      licenseNo = r.ProvLicenseNo || null;
      taxCode = r.ProvTaxCode || null;
    } else {
      licenseNo = r.OrgLicenseNo || null;
      taxCode = r.OrgTaxCode || null;
    }
  }

  const out = {
    id: lc(r.UserId),
    role: r.Role,
    status: r.Status,
    fullName: r.FullName,
    email: r.Email,
    phone: r.Phone,
    orgName: (joined && r.ProvName) || r.OrgName || null,
    orgType: (joined && r.ProvType) || r.OrgType || null,
    createdAt: iso(r.CreatedAt),
    providerId: r.ProviderId || null,
    orgArea: (joined && r.ProvArea) || r.OrgArea || null,
    approvedBy: lc(r.ApprovedBy),
    approvedAt: iso(r.ApprovedAt),
    mustChangePassword: Boolean(r.MustChangePassword),
    rejectReason: r.RejectReason || null
  };

  if (r.Role === 'vet') {
    out.licenseNo = licenseNo;
    out.licenseExpiresOn = toYmdOrNull(r.OrgLicenseExpiresOn);
    out.pendingLicenseExpiresOn = toYmdOrNull(r.PendingLicenseExpiresOn);
    out.specialty = r.Specialty || null;
    out.qualifications = r.Qualifications || null;
    out.experienceYears = r.ExperienceYears !== undefined && r.ExperienceYears !== null ? Number(r.ExperienceYears) : null;
    out.bio = r.Bio || null;
  }

  if (isProv) {
    out.licenseNo = licenseNo;
    out.taxCode = taxCode;
    out.hasLegalInfo = Boolean(licenseNo || taxCode);
    out.hasLicenseDocument = Boolean(r.ProviderId && r.ProvLicenseDocKey);
    out.licenseDocumentUpdatedAt = r.ProviderId ? (iso(r.ProvLicenseDocUpdatedAt) || null) : null;
    if (joined) {
      // Hồ sơ cơ sở hiện hành (chuỗi rỗng → null). `phone` ở đây là SĐT CƠ SỞ, khác SĐT tài khoản `phone`.
      out.facility = {
        address: r.ProvAddress || null,
        phone: r.ProvPhone || null,
        description: r.ProvDescription || null,
        licenseNo,
        taxCode,
        isActive: Boolean(r.ProvIsActive),
        updatedAt: iso(r.ProvUpdatedAt) || null
      };
    }
  }

  return out;
};

module.exports = (db) => ({
  async listUsers({ status, role, q, licenseRenewal, page = 1, limit = 20 }) {
    const p = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    const off = (p - 1) * lim;
    const search = q ? String(q).trim().slice(0, 100) : null;

    const whereClauses = [];
    const params = {
      limit: [T.int, lim],
      offset: [T.int, off]
    };

    if (status) {
      whereClauses.push('u.Status = @status');
      params.status = [T.vstr(10), status];
    }
    if (role) {
      whereClauses.push('u.Role = @role');
      params.role = [T.vstr(10), role];
    }
    if (search) {
      whereClauses.push(`(u.FullName LIKE @like ESCAPE '\\' OR u.Email LIKE @like ESCAPE '\\' OR u.Phone LIKE @like ESCAPE '\\')`);
      params.like = [T.str(110), '%' + search.replace(/[\\%_[]/g, (m) => '\\' + m) + '%'];
    }
    if (licenseRenewal === 'pending') {
      whereClauses.push('u.PendingLicenseExpiresOn IS NOT NULL');
    }

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const countSql = `SELECT COUNT(*) AS total FROM dbo.Users u ${whereSql}`;
    const [countRow] = await db.query(countSql, params);
    const total = countRow ? countRow.total : 0;

    const dataSql = `
      SELECT ${USER_COLS}
      FROM dbo.Users u
      LEFT JOIN dbo.Providers p ON u.ProviderId = p.ProviderId
      ${whereSql}
      ORDER BY u.CreatedAt DESC, u.UserId ASC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `;
    const rows = await db.query(dataSql, params);
    return {
      users: rows.map(mapUser),
      meta: buildMeta({ page: p, limit: lim, total })
    };
  },

  /**
   * Helper that runs operations in a transaction (retries on 1205)
   */
  async transaction(work) {
    return db.transaction(work);
  },

  /**
   * Operations executed within a runner (pool or tx)
   */
  async getUserForUpdate(tx, userId) {
    const rows = await tx.query(
      `SELECT UserId, Role, Status, FullName, Email, Phone, OrgName, OrgType, CreatedAt,
              ProviderId, OrgArea, ApprovedBy, ApprovedAt, MustChangePassword, RejectReason, TokenVersion,
              OrgLicenseNo, OrgTaxCode, OrgLicenseExpiresOn, PendingLicenseExpiresOn,
              PendingLicenseRequestedAt, Specialty, Qualifications, ExperienceYears, Bio
       FROM dbo.Users WITH (UPDLOCK, HOLDLOCK)
       WHERE UserId = @id`,
      { id: [T.guid, userId] }
    );
    const r = rows[0];
    if (!r) return null;
    return {
      ...mapUser(r),
      orgLicenseNo: r.OrgLicenseNo || null,
      orgLicenseExpiresOn: toYmdOrNull(r.OrgLicenseExpiresOn),
      orgTaxCode: r.OrgTaxCode || null,
      tokenVersion: r.TokenVersion !== undefined && r.TokenVersion !== null ? Number(r.TokenVersion) : 0
    };
  },

  async providerExists(tx, providerId) {
    const rows = await tx.query(
      `SELECT 1 AS existsFlag FROM dbo.Providers WITH (UPDLOCK, HOLDLOCK) WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    return rows.length > 0;
  },

  async getProviderLicenseRef(providerId, runner = db) {
    const rows = await runner.query(
      `SELECT LicenseDocKey, LicenseDocMime, LicenseDocUpdatedAt
       FROM dbo.Providers
       WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    const r = rows[0];
    if (!r) return null;
    return {
      key: r.LicenseDocKey || null,
      mime: r.LicenseDocMime || null,
      updatedAt: iso(r.LicenseDocUpdatedAt) || null
    };
  },

  async isProviderActive(tx, providerId) {
    const rows = await tx.query(
      `SELECT IsActive FROM dbo.Providers WITH (UPDLOCK, HOLDLOCK) WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    return rows.length > 0 && Boolean(rows[0].IsActive);
  },

  async countActiveAdmins(tx) {
    const [r] = await tx.query(
      `SELECT COUNT(*) AS total FROM dbo.Users WITH (UPDLOCK, HOLDLOCK) WHERE Role = 'admin' AND Status = 'active'`
    );
    return r ? r.total : 0;
  },

  async insertProvider(tx, p) {
    await tx.query(
      `INSERT INTO dbo.Providers (ProviderId, Name, Area, Type, IsSample, IsActive, LicenseNo, TaxCode, CreatedAt)
       VALUES (@id, @name, @area, @type, @isSample, @isActive, @licenseNo, @taxCode, SYSUTCDATETIME())`,
      {
        id: [T.vstr(50), p.providerId],
        name: [T.str(150), p.name],
        area: [T.str(100), p.area],
        type: [T.vstr(10), p.type],
        isSample: [T.bool, p.isSample ? 1 : 0],
        isActive: [T.bool, p.isActive ? 1 : 0],
        licenseNo: [T.str(50), p.licenseNo || null],
        taxCode: [T.vstr(20), p.taxCode || null]
      }
    );
  },

  async updateUserApproval(tx, { userId, providerId, approvedBy, approvedAt }) {
    try {
      await tx.query(
        `UPDATE dbo.Users
         SET ProviderId = @providerId, Status = 'active', ApprovedBy = @approvedBy, ApprovedAt = @approvedAt
         WHERE UserId = @userId`,
        {
          userId: [T.guid, userId],
          providerId: [T.vstr(50), providerId || null],
          approvedBy: [T.guid, approvedBy],
          approvedAt: [T.dt, approvedAt]
        }
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw new DuplicateError('licenseNo');
      throw e;
    }
  },

  async updateUserRejection(tx, { userId, rejectReason }) {
    await tx.query(
      `UPDATE dbo.Users
       SET Status = 'rejected', RejectReason = @rejectReason
       WHERE UserId = @userId`,
      {
        userId: [T.guid, userId],
        rejectReason: [T.str(200), rejectReason]
      }
    );
  },

  async updateUserStatus(tx, userId, status, incrementTokenVersion = false) {
    if (incrementTokenVersion) {
      await tx.query(
        `UPDATE dbo.Users SET Status = @status, TokenVersion = TokenVersion + 1 WHERE UserId = @id`,
        { id: [T.guid, userId], status: [T.vstr(10), status] }
      );
    } else {
      await tx.query(
        `UPDATE dbo.Users SET Status = @status WHERE UserId = @id`,
        { id: [T.guid, userId], status: [T.vstr(10), status] }
      );
    }
  },

  async disableProviderAndVets(tx, providerId) {
    await tx.query(
      `UPDATE dbo.Providers SET IsActive = 0 WHERE ProviderId = @providerId`,
      { providerId: [T.vstr(50), providerId] }
    );
    await tx.query(
      `UPDATE dbo.Users SET Status = 'disabled', TokenVersion = TokenVersion + 1 WHERE ProviderId = @providerId AND Role = 'vet'
         AND NOT EXISTS (SELECT 1 FROM dbo.Vet_Facilities vf JOIN dbo.Providers p ON p.ProviderId = vf.ProviderId
                         WHERE vf.VetId = dbo.Users.UserId AND vf.Status = 'active' AND vf.ProviderId <> @providerId AND p.IsActive = 1)`,
      { providerId: [T.vstr(50), providerId] }
    );
  },

  async enableProviderOnly(tx, providerId) {
    await tx.query(
      `UPDATE dbo.Providers SET IsActive = 1 WHERE ProviderId = @providerId`,
      { providerId: [T.vstr(50), providerId] }
    );
  },

  // `tx` is optional: read-only flows (e.g. admin viewing a license document) have no transaction and pass null.
  async logAudit(tx, { actorUserId, action, targetType, targetId, detail }) {
    await (tx || db).query(
      `INSERT INTO dbo.AuditLog (ActorUserId, Action, TargetType, TargetId, Detail)
       VALUES (@actorUserId, @action, @targetType, @targetId, @detail)`,
      {
        actorUserId: [T.guid, actorUserId || null],
        action: [T.vstr(40), action],
        targetType: [T.vstr(20), targetType],
        targetId: [T.vstr(50), String(targetId)],
        detail: [T.str(500), detail || null]
      }
    );
  },

  /**
   * Tổng quan hệ thống: đếm bằng SQL COUNT, không tải bản ghi về JS.
   * Cơ sở mẫu (IsSample = 1) không tính vào facilitiesActive.
   */
  async overview() {
    // Providers/Users counts
    const [provRows] = await db.query(`
      SELECT
        SUM(CASE WHEN u.Status = 'pending'  THEN 1 ELSE 0 END) AS pPending,
        SUM(CASE WHEN u.Status = 'active'   THEN 1 ELSE 0 END) AS pActive,
        SUM(CASE WHEN u.Status = 'disabled' THEN 1 ELSE 0 END) AS pDisabled,
        SUM(CASE WHEN u.Status = 'rejected' THEN 1 ELSE 0 END) AS pRejected
      FROM dbo.Users u
      WHERE u.Role = 'provider'
    `);

    const [facilityRow] = await db.query(`
      SELECT COUNT(*) AS total FROM dbo.Providers WHERE IsActive = 1 AND IsSample = 0
    `);

    const [vetRow] = await db.query(`
      SELECT COUNT(*) AS total FROM dbo.Users WHERE Role = 'vet' AND Status = 'active'
    `);

    const [custRow] = await db.query(`
      SELECT COUNT(*) AS total FROM dbo.Users WHERE Role = 'customer' AND Status = 'active'
    `);

    const [bkRows] = await db.query(`
      SELECT
        SUM(CASE WHEN Status = 'pending'   THEN 1 ELSE 0 END) AS bPending,
        SUM(CASE WHEN Status = 'confirmed' THEN 1 ELSE 0 END) AS bConfirmed,
        SUM(CASE WHEN Status = 'completed' THEN 1 ELSE 0 END) AS bCompleted,
        SUM(CASE WHEN Status = 'cancelled' THEN 1 ELSE 0 END) AS bCancelled,
        SUM(CASE WHEN Status = 'no_show'   THEN 1 ELSE 0 END) AS bNoShow,
        COUNT(*) AS bTotal
      FROM dbo.Bookings
    `);

    const [kcRows] = await db.query(`
      SELECT
        COUNT(DISTINCT DocSlug) AS docs,
        SUM(CASE WHEN ReviewStatus = 'pending-veterinary-review' THEN 1 ELSE 0 END) AS chunks,
        COUNT(*) AS totalChunks,
        SUM(CASE WHEN ReviewStatus = 'approved' THEN 1 ELSE 0 END) AS approvedChunks
      FROM dbo.Knowledge_Chunks
    `);

    // Đếm docs theo trạng thái (pending/approved/rejected/mixed)
    const docStatusRows = await db.query(`
      SELECT
        CASE WHEN COUNT(DISTINCT ReviewStatus) > 1 THEN 'mixed' ELSE MIN(ReviewStatus) END AS DocStatus,
        COUNT(*) AS DocCount
      FROM (
        SELECT DocSlug, ReviewStatus
        FROM dbo.Knowledge_Chunks
      ) sub
      GROUP BY DocSlug
    `);

    const docCounts = { pending: 0, approved: 0, rejected: 0, mixed: 0 };
    for (const r of docStatusRows) {
      if (r.DocStatus === 'pending-veterinary-review') docCounts.pending += Number(r.DocCount);
      else if (r.DocStatus === 'approved') docCounts.approved += Number(r.DocCount);
      else if (r.DocStatus === 'rejected') docCounts.rejected += Number(r.DocCount);
      else if (r.DocStatus === 'mixed') docCounts.mixed += Number(r.DocCount);
    }

    const pr = provRows || {};
    const br = bkRows || {};
    const kr = kcRows || {};

    return {
      providers: {
        pending:  Number(pr.pPending)  || 0,
        active:   Number(pr.pActive)   || 0,
        disabled: Number(pr.pDisabled) || 0,
        rejected: Number(pr.pRejected) || 0
      },
      facilitiesActive: Number(facilityRow ? facilityRow.total : 0),
      vetsActive:       Number(vetRow ? vetRow.total : 0),
      customersActive:  Number(custRow ? custRow.total : 0),
      bookings: {
        pending:   Number(br.bPending)   || 0,
        confirmed: Number(br.bConfirmed) || 0,
        completed: Number(br.bCompleted) || 0,
        cancelled: Number(br.bCancelled) || 0,
        no_show:   Number(br.bNoShow)    || 0,
        total:     Number(br.bTotal)     || 0
      },
      knowledge: {
        docs:          Number(kr.docs)           || 0,
        pendingDocs:   docCounts.pending,
        approvedDocs:  docCounts.approved,
        rejectedDocs:  docCounts.rejected,
        mixedDocs:     docCounts.mixed,
        chunks:        Number(kr.totalChunks)    || 0,
        approvedChunks: Number(kr.approvedChunks) || 0
      }
    };
  },

  /**
   * B3b: danh sách cơ sở kèm thông tin chuỗi cho admin. KHÔNG chọn cột pháp lý/liên hệ
   * (LicenseNo, TaxCode, Phone, Address, LicenseDoc*, OwnerUserId...). Một batch hai SELECT:
   * tổng và trang cùng WHERE; mọi cột đều có alias bảng (p/pp/bc) để tránh "Ambiguous column".
   */
  async listProviders({ q, chain = 'all', page = 1, limit = 20 }) {
    const p = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    const off = (p - 1) * lim;
    const search = q ? String(q).trim().slice(0, 100).toLowerCase() : null;

    const where = [];
    const params = {
      limit: [T.int, lim],
      offset: [T.int, off]
    };
    if (chain === 'root') where.push('p.ParentProviderId IS NULL');
    else if (chain === 'branch') where.push('p.ParentProviderId IS NOT NULL');
    else if (chain === 'standalone') where.push('p.ParentProviderId IS NULL AND bc.BranchCount = 0');
    else if (chain === 'parent') where.push('bc.BranchCount > 0');
    if (search) {
      where.push(`(LOWER(p.Name) LIKE @like ESCAPE '\\' OR LOWER(p.ProviderId) LIKE @like ESCAPE '\\')`);
      params.like = [T.str(110), '%' + search.replace(/[\\%_[]/g, (m) => '\\' + m) + '%'];
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const fromSql = `
      FROM dbo.Providers p
      LEFT JOIN dbo.Providers pp ON pp.ProviderId = p.ParentProviderId
      OUTER APPLY (
        SELECT COUNT(*) AS BranchCount FROM dbo.Providers c WHERE c.ParentProviderId = p.ProviderId
      ) bc`;

    const result = await db.exec(
      `SELECT COUNT(*) AS total ${fromSql} ${whereSql};
       SELECT p.ProviderId AS ProviderId, p.Name AS Name, p.Area AS Area, p.IsActive AS IsActive,
              p.IsSample AS IsSample, p.ParentProviderId AS ParentProviderId,
              pp.Name AS ParentName, bc.BranchCount AS BranchCount
       ${fromSql}
       ${whereSql}
       ORDER BY p.Name ASC, p.ProviderId ASC
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;`,
      params
    );
    const sets = result.recordsets || [];
    const total = sets[0] && sets[0][0] ? Number(sets[0][0].total) || 0 : 0;
    const rows = sets[1] || [];
    return {
      items: rows.map((r) => ({
        providerId: r.ProviderId,
        name: r.Name,
        area: r.Area || null,
        isActive: Boolean(r.IsActive),
        isSample: Boolean(r.IsSample),
        parentProviderId: r.ParentProviderId || null,
        parentName: r.ParentName || null,
        branchCount: Number(r.BranchCount) || 0
      })),
      meta: buildMeta({ page: p, limit: lim, total })
    };
  },

  async getProviderChainInfo(providerId, runner = db) {
    const [r] = await runner.query(
      `SELECT ProviderId, Name, IsSample, IsActive, ParentProviderId
       FROM dbo.Providers WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    if (!r) return null;
    return {
      providerId: r.ProviderId,
      name: r.Name,
      isSample: Boolean(r.IsSample),
      isActive: Boolean(r.IsActive),
      parentProviderId: r.ParentProviderId || null
    };
  },

  async listProviderBranches(providerId, runner = db) {
    const rows = await runner.query(
      `SELECT ProviderId, Name, IsActive
       FROM dbo.Providers
       WHERE ParentProviderId = @id
       ORDER BY Name ASC, ProviderId ASC`,
      { id: [T.vstr(50), providerId] }
    );
    return rows.map((r) => ({
      providerId: r.ProviderId,
      name: r.Name,
      isActive: Boolean(r.IsActive)
    }));
  },

  async setProviderParent(providerId, parentProviderId, runner = db) {
    await runner.query(
      `UPDATE dbo.Providers SET ParentProviderId = @parentId WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId], parentId: [T.vstr(50), parentProviderId] }
    );
  },

  async findActiveVetByLicenseNo(tx, licenseNo, excludeUserId) {
    if (!licenseNo) return null;
    const rows = await tx.query(
      `SELECT TOP 1 UserId
       FROM dbo.Users WITH (UPDLOCK)
       WHERE Role = 'vet' AND Status = 'active' AND OrgLicenseNo = @licenseNo AND UserId <> @excludeId`,
      { licenseNo: [T.str(50), licenseNo], excludeId: [T.guid, excludeUserId] }
    );
    return rows[0] ? lc(rows[0].UserId) : null;
  },

  async approveLicenseRenewal(tx, userId, expiresOn) {
    const rows = await tx.query(
      `UPDATE dbo.Users
       SET OrgLicenseExpiresOn = PendingLicenseExpiresOn,
           PendingLicenseExpiresOn = NULL,
           PendingLicenseRequestedAt = NULL
       WHERE UserId = @id AND Role = 'vet' AND PendingLicenseExpiresOn = CAST(@expiresOn AS DATE);
       SELECT @@ROWCOUNT AS n;`,
      { id: [T.guid, userId], expiresOn: [T.vstr(10), expiresOn] }
    );
    return Number(rows[0]?.n || 0) > 0;
  },

  async rejectLicenseRenewal(tx, userId) {
    const rows = await tx.query(
      `UPDATE dbo.Users
       SET PendingLicenseExpiresOn = NULL,
           PendingLicenseRequestedAt = NULL
       WHERE UserId = @id AND Role = 'vet' AND PendingLicenseExpiresOn IS NOT NULL;
       SELECT @@ROWCOUNT AS n;`,
      { id: [T.guid, userId] }
    );
    return Number(rows[0]?.n || 0) > 0;
  },

  async updateVetLicense(tx, userId, { licenseNo, licenseExpiresOn } = {}) {
    const sets = [];
    const params = { id: [T.guid, userId] };
    if (licenseNo !== undefined) {
      sets.push('OrgLicenseNo = @licenseNo');
      params.licenseNo = [T.str(50), licenseNo];
    }
    if (licenseExpiresOn !== undefined) {
      sets.push('OrgLicenseExpiresOn = @licenseExpiresOn');
      params.licenseExpiresOn = [T.vstr(10), licenseExpiresOn];
    }
    if (!sets.length) return;
    try {
      await tx.exec(`UPDATE dbo.Users SET ${sets.join(', ')} WHERE UserId = @id`, params);
    } catch (e) {
      if (isUniqueViolation(e)) throw new DuplicateError('licenseNo');
      throw e;
    }
  }
});
