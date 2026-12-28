'use strict';
const { T, lc, iso } = require('./db');
const { CHARGES_SQL } = require('./money-sql');
const { AWAITING_CLOSE_SQL } = require('./booking.model');
const { NEEDS_REASSIGN_SQL } = require('../utils/vet-availability');
const { buildMeta } = require('../utils/pagination');

const VET_COLS = `u.UserId, u.Role, u.Status, u.FullName, u.Email, u.Phone, u.CreatedAt,
                  u.ProviderId, u.MustChangePassword, u.TokenVersion`;

const mapVet = (r) => r && ({
  id: lc(r.UserId),
  role: r.Role,
  status: r.Status,
  fullName: r.FullName,
  email: r.Email,
  phone: r.Phone,
  createdAt: iso(r.CreatedAt),
  providerId: r.ProviderId || null,
  mustChangePassword: Boolean(r.MustChangePassword),
  tokenVersion: r.TokenVersion !== undefined && r.TokenVersion !== null ? Number(r.TokenVersion) : 0
});

const PROVIDER_COLS = `ProviderId, Name, Area, Type, Address, Phone, Description, LicenseNo, TaxCode,
                       LicenseDocKey, LicenseDocMime, LicenseDocUpdatedAt, IsActive, IsSample, UpdatedAt`;

const mapProviderProfile = (r) => r && ({
  id: r.ProviderId,
  name: r.Name,
  area: r.Area,
  type: r.Type,
  address: r.Address || null,
  phone: r.Phone || null,
  description: r.Description || null,
  licenseNo: r.LicenseNo || null,
  taxCode: r.TaxCode || null,
  hasLicenseDocument: Boolean(r.LicenseDocKey),
  licenseDocumentUpdatedAt: iso(r.LicenseDocUpdatedAt) || null,
  isActive: Boolean(r.IsActive),
  isSample: Boolean(r.IsSample),
  updatedAt: iso(r.UpdatedAt)
});

module.exports = (db) => ({
  async listVets({ providerId, page = 1, limit = 20 }) {
    const p = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    const off = (p - 1) * lim;

    const params = {
      providerId: [T.vstr(50), providerId],
      limit: [T.int, lim],
      offset: [T.int, off]
    };

    const countSql = `SELECT COUNT(*) AS total FROM dbo.Users u WHERE u.Role = 'vet' AND u.ProviderId = @providerId`;
    const [countRow] = await db.query(countSql, params);
    const total = countRow ? countRow.total : 0;

    const dataSql = `
      SELECT ${VET_COLS}
      FROM dbo.Users u
      WHERE u.Role = 'vet' AND u.ProviderId = @providerId
      ORDER BY u.CreatedAt DESC, u.UserId ASC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `;
    const rows = await db.query(dataSql, params);
    return {
      vets: rows.map(mapVet),
      meta: buildMeta({ page: p, limit: lim, total })
    };
  },

  async listVetOptions(providerId) {
    const rows = await db.query(
      `SELECT TOP 200 u.UserId, u.FullName, u.ProviderId AS PrimaryProviderId
       FROM dbo.Vet_Facilities vf
       JOIN dbo.Users u ON u.UserId = vf.VetId
       WHERE vf.ProviderId = @providerId AND vf.Status = 'active' AND u.Status = 'active' AND u.Role = 'vet'
       ORDER BY CASE WHEN u.ProviderId = @providerId THEN 0 ELSE 1 END, u.FullName ASC, u.UserId ASC`,
      { providerId: [T.vstr(50), providerId] }
    );
    return rows.map((r) => ({
      id: lc(r.UserId),
      fullName: r.FullName,
      isPrimary: r.PrimaryProviderId === providerId
    }));
  },

  async getVetForUpdate(tx, vetId) {
    const rows = await tx.query(
      `SELECT UserId, Role, Status, FullName, Email, Phone, CreatedAt, ProviderId, MustChangePassword, TokenVersion
       FROM dbo.Users WITH (UPDLOCK, HOLDLOCK)
       WHERE UserId = @id AND Role = 'vet'`,
      { id: [T.guid, vetId] }
    );
    return mapVet(rows[0]);
  },

  async updateVetStatus(tx, vetId, status, incrementTokenVersion = false) {
    if (incrementTokenVersion) {
      await tx.query(
        `UPDATE dbo.Users SET Status = @status, TokenVersion = TokenVersion + 1 WHERE UserId = @id`,
        { id: [T.guid, vetId], status: [T.vstr(10), status] }
      );
    } else {
      await tx.query(
        `UPDATE dbo.Users SET Status = @status WHERE UserId = @id`,
        { id: [T.guid, vetId], status: [T.vstr(10), status] }
      );
    }
  },

  async transaction(work) {
    return db.transaction(work);
  },

  async getProviderProfile(providerId, runner = db) {
    const rows = await runner.query(
      `SELECT ${PROVIDER_COLS}
       FROM dbo.Providers
       WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    return mapProviderProfile(rows[0]) || null;
  },

  async getOverview(providerId, { today, nowTime, weekEnd }, runner = db) {
    const p = { id: [T.vstr(50), providerId], today: [T.ymd, today], nowTime: [T.vstr(5), nowTime], weekEnd: [T.ymd, weekEnd] };
    const [b] = await runner.query(
      `SELECT
         COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'pending' THEN 1 ELSE 0 END), 0) AS TPending,
         COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'confirmed' THEN 1 ELSE 0 END), 0) AS TConfirmed,
         COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'completed' THEN 1 ELSE 0 END), 0) AS TCompleted,
         COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'cancelled' THEN 1 ELSE 0 END), 0) AS TCancelled,
         COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'no_show' THEN 1 ELSE 0 END), 0) AS TNoShow,
         COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) THEN 1 ELSE 0 END), 0) AS TTotal,
         COALESCE(SUM(CASE WHEN Status = 'pending' AND BookingDate >= CAST(@today AS DATE) THEN 1 ELSE 0 END), 0) AS PendingFrom,
         COALESCE(SUM(CASE WHEN Status = 'pending' AND BookingDate < CAST(@today AS DATE) THEN 1 ELSE 0 END), 0) AS PendingBefore,
         COALESCE(SUM(CASE WHEN Status IN ('pending','confirmed') AND BookingDate >= CAST(@today AS DATE) AND BookingDate <= CAST(@weekEnd AS DATE) THEN 1 ELSE 0 END), 0) AS Upcoming,
         COALESCE(SUM(CASE WHEN ${AWAITING_CLOSE_SQL('b')} THEN 1 ELSE 0 END), 0) AS AwaitingClose
       FROM dbo.Bookings b WHERE b.ProviderId = @id`, p);
    const [v] = await runner.query(
      `SELECT
         COALESCE(SUM(CASE WHEN Status = 'active' THEN 1 ELSE 0 END), 0) AS Active,
         COALESCE(SUM(CASE WHEN Status = 'disabled' THEN 1 ELSE 0 END), 0) AS Disabled
       FROM dbo.Users WHERE Role = 'vet' AND ProviderId = @id`, { id: p.id });
    const [sv] = await runner.query(
      `SELECT
         COALESCE(SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END), 0) AS Active,
         COALESCE(SUM(CASE WHEN IsActive = 0 THEN 1 ELSE 0 END), 0) AS Inactive
       FROM dbo.Services WHERE ProviderId = @id`, { id: p.id });
    // F-6: số lịch cần điều phối lại (bác sĩ giữ chỗ đã báo vắng) — tính động, cùng điều kiện với danh sách lịch.
    const [nr] = await runner.query(
      `SELECT COUNT(*) AS n FROM dbo.Bookings b WHERE b.ProviderId = @id AND ${NEEDS_REASSIGN_SQL('b')}`,
      { id: p.id, today: p.today });
    const n = (x) => Number(x || 0);
    return {
      bookings: {
        today: { pending: n(b.TPending), confirmed: n(b.TConfirmed), completed: n(b.TCompleted),
                 cancelled: n(b.TCancelled), no_show: n(b.TNoShow), total: n(b.TTotal) },
        pendingFromToday: n(b.PendingFrom),
        pendingBeforeToday: n(b.PendingBefore),
        upcoming7Days: n(b.Upcoming)
      },
      vets: { active: n(v.Active), disabled: n(v.Disabled) },
      services: { active: n(sv.Active), inactive: n(sv.Inactive) },
      awaitingClose: n(b.AwaitingClose),
      needsReassignCount: n(nr && nr.n)
    };
  },

  async getRevenue(providerId, { fromDate, toDate }, runner = db) {
    const rows = await runner.query(
      `SELECT CONVERT(CHAR(10), BookingDate, 23) AS RevenueDate,
              COUNT(*) AS CompletedCount,
              COALESCE(SUM(t.Total), 0) AS RevenueVnd
       FROM dbo.Bookings
       CROSS APPLY (SELECT CAST(Bookings.PriceVnd + ${CHARGES_SQL('Bookings')} AS BIGINT) AS Total) t
       WHERE ProviderId = @id
         AND Status = 'completed'
         AND BookingDate >= CAST(@fromDate AS DATE)
         AND BookingDate <= CAST(@toDate AS DATE)
       GROUP BY BookingDate
       ORDER BY BookingDate`,
      { id: [T.vstr(50), providerId], fromDate: [T.ymd, fromDate], toDate: [T.ymd, toDate] }
    );
    const [all] = await runner.query(
      `SELECT COUNT(*) AS CompletedCount,
              COALESCE(SUM(t.Total), 0) AS RevenueVnd
       FROM dbo.Bookings
       CROSS APPLY (SELECT CAST(Bookings.PriceVnd + ${CHARGES_SQL('Bookings')} AS BIGINT) AS Total) t
       WHERE ProviderId = @id AND Status = 'completed'`,
      { id: [T.vstr(50), providerId] }
    );
    return {
      daily: rows.map((r) => ({
        date: r.RevenueDate,
        completedCount: Number(r.CompletedCount || 0),
        revenueVnd: Number(r.RevenueVnd || 0)
      })),
      allTimeCompletedCount: Number(all?.CompletedCount || 0),
      allTimeRevenueVnd: Number(all?.RevenueVnd || 0)
    };
  },

  async listServiceCategories(providerId, runner = db) {
    const rows = await runner.query(
      `SELECT Category, MAX(CategoryLabel) AS CategoryLabel, COUNT(*) AS Cnt
       FROM dbo.Services WHERE ProviderId = @id AND IsActive = 1
       GROUP BY Category ORDER BY Category ASC`,
      { id: [T.vstr(50), providerId] });
    return rows.map((r) => ({ category: r.Category, categoryLabel: r.CategoryLabel, count: Number(r.Cnt) }));
  },

  async getProviderForUpdate(tx, providerId) {
    const rows = await tx.query(
      `SELECT ${PROVIDER_COLS}
       FROM dbo.Providers WITH (UPDLOCK, HOLDLOCK)
       WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    return mapProviderProfile(rows[0]) || null;
  },

  async getLicenseDocRef(providerId, runner = db) {
    const rows = await runner.query(
      `SELECT LicenseDocKey, LicenseDocMime, LicenseDocUpdatedAt
       FROM dbo.Providers
       WHERE ProviderId = @id`,
      { id: [T.vstr(50), providerId] }
    );
    const r = rows[0];
    if (!r || !r.LicenseDocKey) return null;
    return {
      key: r.LicenseDocKey,
      mime: r.LicenseDocMime,
      updatedAt: iso(r.LicenseDocUpdatedAt) || null
    };
  },

  async setLicenseDoc(tx, providerId, { key, mime, at }) {
    await tx.query(
      `UPDATE dbo.Providers
       SET LicenseDocKey = @key, LicenseDocMime = @mime, LicenseDocUpdatedAt = @at, UpdatedAt = @at
       WHERE ProviderId = @id`,
      {
        id: [T.vstr(50), providerId],
        key: [T.vstr(200), key],
        mime: [T.vstr(40), mime],
        at: [T.dt, at]
      }
    );
  },

  async clearLicenseDoc(tx, providerId, updatedAt) {
    await tx.query(
      `UPDATE dbo.Providers
       SET LicenseDocKey = NULL, LicenseDocMime = NULL, LicenseDocUpdatedAt = NULL, UpdatedAt = @at
       WHERE ProviderId = @id`,
      {
        id: [T.vstr(50), providerId],
        at: [T.dt, updatedAt]
      }
    );
  },

  async updateProviderProfile(tx, providerId, fields, updatedAt) {
    await tx.query(
      `UPDATE dbo.Providers
       SET Address = @address, Phone = @phone, Description = @description,
           LicenseNo = @licenseNo, TaxCode = @taxCode, UpdatedAt = @updatedAt
       WHERE ProviderId = @id`,
      {
        id: [T.vstr(50), providerId],
        address: [T.str(200), fields.address],
        phone: [T.vstr(20), fields.phone],
        description: [T.str(500), fields.description],
        licenseNo: [T.str(50), fields.licenseNo],
        taxCode: [T.vstr(20), fields.taxCode],
        updatedAt: [T.dt, updatedAt]
      }
    );
  },

  async listServices({ providerId, page = 1, limit = 20 }) {
    const p = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    const off = (p - 1) * lim;

    const params = {
      providerId: [T.vstr(50), providerId],
      limit: [T.int, lim],
      offset: [T.int, off]
    };

    const countSql = `SELECT COUNT(*) AS total FROM dbo.Services WHERE ProviderId = @providerId`;
    const [countRow] = await db.query(countSql, params);
    const total = countRow ? countRow.total : 0;

    const dataSql = `
      SELECT ServiceId, ProviderId, Category, CategoryLabel, Name, Description, PriceVnd, Unit, SlotCapacity, DurationMinutes, DepositPercent, IsActive, IsSample, CreatedAt
      FROM dbo.Services
      WHERE ProviderId = @providerId
      ORDER BY CreatedAt DESC, ServiceId ASC
      OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `;
    const rows = await db.query(dataSql, params);
    return {
      services: rows.map((r) => ({
        id: r.ServiceId,
        providerId: r.ProviderId,
        category: r.Category,
        categoryLabel: r.CategoryLabel,
        name: r.Name,
        description: r.Description,
        priceVnd: r.PriceVnd,
        unit: r.Unit,
        slotCapacity: r.SlotCapacity,
        depositPercent: r.DepositPercent || 0,
        durationMinutes: r.DurationMinutes,
        isActive: Boolean(r.IsActive),
        isSample: Boolean(r.IsSample),
        createdAt: iso(r.CreatedAt)
      })),
      meta: buildMeta({ page: p, limit: lim, total })
    };
  },

  async countServices(tx, providerId) {
    const rows = await tx.query(
      `SELECT COUNT(*) AS total FROM dbo.Services WITH (UPDLOCK, HOLDLOCK) WHERE ProviderId = @providerId`,
      { providerId: [T.vstr(50), providerId] }
    );
    return rows[0] ? rows[0].total : 0;
  },

  async getServiceForUpdate(tx, serviceId) {
    const rows = await tx.query(
      `SELECT ServiceId, ProviderId, Category, CategoryLabel, Name, Description, PriceVnd, Unit, SlotCapacity, DurationMinutes, DepositPercent, IsActive, IsSample, CreatedAt
       FROM dbo.Services WITH (UPDLOCK, HOLDLOCK)
       WHERE ServiceId = @id`,
      { id: [T.vstr(50), serviceId] }
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.ServiceId,
      providerId: r.ProviderId,
      category: r.Category,
      categoryLabel: r.CategoryLabel,
      name: r.Name,
      description: r.Description,
      priceVnd: r.PriceVnd,
      unit: r.Unit,
      slotCapacity: r.SlotCapacity,
      depositPercent: r.DepositPercent || 0,
        durationMinutes: r.DurationMinutes,
      isActive: Boolean(r.IsActive),
      isSample: Boolean(r.IsSample),
      createdAt: iso(r.CreatedAt)
    };
  },

  async findServiceByName(tx, providerId, name, excludeServiceId = null) {
    let sql = `SELECT ServiceId, Name FROM dbo.Services WITH (UPDLOCK, HOLDLOCK)
               WHERE ProviderId = @providerId AND LOWER(LTRIM(RTRIM(Name))) = LOWER(LTRIM(RTRIM(@name)))`;
    const params = {
      providerId: [T.vstr(50), providerId],
      name: [T.str(200), name]
    };
    if (excludeServiceId) {
      sql += ` AND ServiceId <> @excludeId`;
      params.excludeId = [T.vstr(50), excludeServiceId];
    }
    const rows = await tx.query(sql, params);
    return rows[0] || null;
  },

  async serviceIdExists(tx, serviceId) {
    const rows = await tx.query(
      `SELECT 1 AS existsFlag FROM dbo.Services WITH (UPDLOCK, HOLDLOCK) WHERE ServiceId = @id`,
      { id: [T.vstr(50), serviceId] }
    );
    return rows.length > 0;
  },

  async createService(tx, service) {
    await tx.query(
      `INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, Description, PriceVnd, Unit, SlotCapacity, DurationMinutes, DepositPercent, IsActive, IsSample, CreatedAt)
       VALUES (@id, @providerId, @category, @categoryLabel, @name, @description, @priceVnd, @unit, @slotCapacity, @durationMinutes, @depositPercent, @isActive, @isSample, @createdAt)`,
      {
        id: [T.vstr(50), service.id],
        providerId: [T.vstr(50), service.providerId],
        category: [T.vstr(10), service.category],
        categoryLabel: [T.str(50), service.categoryLabel],
        name: [T.str(200), service.name],
        description: [T.str(500), service.description || ''],
        priceVnd: [T.int, service.priceVnd],
        unit: [T.str(30), service.unit],
        slotCapacity: [T.int, service.slotCapacity],
        durationMinutes: [T.int, service.durationMinutes],
        depositPercent: [T.int, service.depositPercent || 0],
        isActive: [T.bool, service.isActive ? 1 : 0],
        isSample: [T.bool, service.isSample ? 1 : 0],
        createdAt: [T.dt, service.createdAt]
      }
    );
  },

  async updateService(tx, serviceId, fields) {
    await tx.query(
      `UPDATE dbo.Services
       SET Category = @category, CategoryLabel = @categoryLabel, Name = @name,
           Description = @description, PriceVnd = @priceVnd, Unit = @unit, SlotCapacity = @slotCapacity, DurationMinutes = @durationMinutes, DepositPercent = @depositPercent
       WHERE ServiceId = @id`,
      {
        id: [T.vstr(50), serviceId],
        category: [T.vstr(10), fields.category],
        categoryLabel: [T.str(50), fields.categoryLabel],
        name: [T.str(200), fields.name],
        description: [T.str(500), fields.description || ''],
        priceVnd: [T.int, fields.priceVnd],
        unit: [T.str(30), fields.unit],
        slotCapacity: [T.int, fields.slotCapacity],
        durationMinutes: [T.int, fields.durationMinutes],
        depositPercent: [T.int, fields.depositPercent || 0]
      }
    );
  },

  async setServiceActive(tx, serviceId, isActive) {
    await tx.query(
      `UPDATE dbo.Services SET IsActive = @isActive WHERE ServiceId = @id`,
      {
        id: [T.vstr(50), serviceId],
        isActive: [T.bool, isActive ? 1 : 0]
      }
    );
  }
});