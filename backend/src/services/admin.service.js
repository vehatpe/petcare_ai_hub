'use strict';
const { notFound, conflict, validation, forbidden, AppError, DuplicateError } = require('../utils/errors');
const { parsePagination, buildMeta } = require('../utils/pagination');
const { VALID_BOOKING_STATUSES } = require('../utils/booking-state');
const { nowInTz, isValidYmd } = require('../utils/time');
const { parseLegalField } = require('../utils/validators');
const { licenseStatus, isExpiredAt } = require('../utils/vet-license');
const { createVetDocumentService } = require('./vet-document.service');
const bcrypt = require('bcryptjs');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { createSafeMail } = require('../utils/safe-mail');
const emailTemplates = require('../utils/email-templates');
const { generateTempPassword } = require('../utils/temp-password');
const { NOTIFICATION_TYPES: NT, formatDate, formatWhen, MAX_WHEN_LIST } = require('../utils/notification-types');

/**
 * Tạo slug từ orgName:
 * - NFD bỏ dấu tổ hợp (diacritics)
 * - đ / Đ -> d
 * - chữ thường
 * - ký tự không [a-z0-9] thành '-'
 * - gộp '-' liền nhau, bỏ '-' đầu/cuối
 * - nếu rỗng -> 'co-so'
 */
function slugifyOrgName(name) {
  if (!name) return 'co-so';
  let s = String(name).trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'co-so';
}

/**
 * Cắt baseSlug sao cho khi ghép hậu tố suffix (ví dụ '-2', '-10')
 * tổng độ dài không vượt quá maxLen (50 ký tự).
 */
function makeCandidateId(baseSlug, suffixNum, maxLen = 50) {
  if (suffixNum <= 1) {
    return baseSlug.slice(0, maxLen).replace(/-+$/, '');
  }
  const suffix = `-${suffixNum}`;
  const allowedBaseLen = maxLen - suffix.length;
  const trimmedBase = baseSlug.slice(0, allowedBaseLen).replace(/-+$/, '');
  return `${trimmedBase}${suffix}`;
}

const CHAIN_FILTERS = ['all', 'root', 'branch', 'standalone', 'parent'];

const MIME_TO_EXT = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg'
};

function createAdminService({ models, config, storageService, clock = () => new Date(), logger = null, vetDocumentService = null, notificationService = null, mailer = null, chainService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const safeMail = createSafeMail({ mailer, logger });
  /**
   * R2A (sau commit, best-effort): email quyết định duyệt/từ chối hồ sơ — kênh DUY NHẤT tới được người chưa đăng nhập được
   * (chuông thông báo không tới). Không gửi cho tài khoản đã bị khóa; KHÔNG đưa lý do từ chối (do admin gõ tay) vào email.
   */
  async function emailAccountDecision(userId, role, kind) {
    if (!safeMail.enabled) return;
    try {
      const u = await models.users.findById(userId);
      if (!u || !u.email || u.status === 'disabled') return;
      safeMail.dispatch(kind, () => ({ to: u.email, ...emailTemplates[kind]({ appBaseUrl: config.mail?.appBaseUrl, role }) }));
    } catch (_) {
      // best-effort: không ghi địa chỉ/nội dung vào log (quy tắc 14b)
    }
  }
  const adminModel = models.admin;
  /**
   * R1 (sau commit, best-effort theo F6): báo khách có lịch pending/confirmed từ hôm nay trở đi tại cơ sở vừa bị khóa.
   * MỘT truy vấn gom (không N+1), một thông báo/khách (tối đa 3 mốc + "và N lịch khác"), không nêu lý do khóa.
   * dedupeKey = facility_suspended:<providerId>:<mốc giây của lần khóa>. Cơ sở không có lịch -> không thông báo.
   */
  async function notifyFacilitySuspended(providerId, stampSec) {
    const today = nowInTz(clock(), config.timezone).date;
    const rows = await models.bookings.listUpcomingCustomersByProvider(providerId, today);
    if (!rows.length) return;
    const byOwner = new Map();
    for (const r of rows) {
      if (!byOwner.has(r.ownerId)) byOwner.set(r.ownerId, []);
      byOwner.get(r.ownerId).push(r);
    }
    for (const [ownerId, list] of byOwner) {
      await notifier.send([ownerId], {
        type: NT.BOOKING_FACILITY_SUSPENDED,
        params: {
          audience: 'customer',
          providerId,
          providerName: list[0].providerName || 'Cơ sở',
          whenList: list.slice(0, MAX_WHEN_LIST).map((r) => formatWhen(r.date, r.time)),
          moreCount: Math.max(0, list.length - MAX_WHEN_LIST)
        },
        dedupeKey: `facility_suspended:${providerId}:${stampSec}`
      });
    }
  }

  const vetDocs = vetDocumentService || createVetDocumentService({ models, storageService, clock, logger });

  return {
    async getProviderLicenseDocument(adminUser, providerId) {
      const ref = await adminModel.getProviderLicenseRef(providerId);
      if (!ref || !ref.key) {
        throw notFound('Không tìm thấy giấy phép của cơ sở.');
      }
      const buffer = await storageService.readPrivate(ref.key);
      await adminModel.logAudit(null, {
        actorUserId: adminUser.id,
        action: 'license_doc_viewed',
        targetType: 'provider',
        targetId: providerId,
        detail: null
      });
      return {
        buffer,
        mime: ref.mime,
        ext: MIME_TO_EXT[ref.mime] || 'bin'
      };
    },

    async listUsers(query = {}) {
      const { page, limit } = parsePagination(query);
      const role = query.role ? String(query.role).trim() : undefined;
      const licenseRenewal = query.licenseRenewal !== undefined ? String(query.licenseRenewal).trim() : undefined;
      if (licenseRenewal !== undefined) {
        if (licenseRenewal !== 'pending') {
          throw validation('Giá trị licenseRenewal không hợp lệ.', { licenseRenewal: 'Chỉ hỗ trợ licenseRenewal=pending.' });
        }
        if (role !== 'vet') {
          throw validation('Bộ lọc licenseRenewal chỉ áp dụng khi role=vet.', { licenseRenewal: 'Chỉ áp dụng cho vai trò bác sĩ (role=vet).' });
        }
      }
      const res = await adminModel.listUsers({
        status: query.status ? String(query.status).trim() : undefined,
        role,
        q: query.q ? String(query.q).trim() : undefined,
        licenseRenewal,
        page,
        limit
      });
      const todayYmd = nowInTz(clock(), config.timezone).date;
      // Giấy tờ của bác sĩ: MỘT truy vấn theo lô, chỉ { type, updatedAt } (không lộ khóa tệp).
      const docMap = await models.vetDocuments.listTypesByVets(res.users.filter((u) => u.role === 'vet').map((u) => u.id));
      res.users = res.users.map((u) => (
        u.role === 'vet'
          ? {
            ...u,
            licenseStatus: licenseStatus(u.licenseExpiresOn, todayYmd, config.vetLicenseExpiringDays),
            documents: docMap.get(u.id) || []
          }
          : u
      ));
      return res;
    },

    async approve(adminId, userId, { area } = {}) {
      const approved = await adminModel.transaction(async (tx) => {
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng cần duyệt.');

        if (user.role !== 'provider' && user.role !== 'vet') {
          throw new AppError(400, 'invalid_role', 'Chỉ có thể phê duyệt tài khoản đối tác (provider) hoặc bác sĩ độc lập (vet).');
        }

        if (user.status === 'active') {
          throw conflict('Tài khoản này đã được duyệt trước đó.');
        }

        if (user.status !== 'pending') {
          throw conflict('Chỉ có thể phê duyệt tài khoản đang ở trạng thái chờ duyệt (pending).');
        }

        if (user.role === 'vet') {
          if (user.providerId) {
            throw conflict('Bác sĩ này đã thuộc một cơ sở nên không thuộc luồng duyệt bác sĩ độc lập.');
          }
          const todayYmd = nowInTz(clock(), config.timezone).date;
          if (isExpiredAt(user.orgLicenseExpiresOn, todayYmd)) {
            throw new AppError(422, 'license_expired', 'Chứng chỉ hành nghề của bác sĩ đã hết hạn. Vui lòng từ chối để bác sĩ đăng ký lại.');
          }
          if (user.orgLicenseNo && await adminModel.findActiveVetByLicenseNo(tx, user.orgLicenseNo, userId)) {
            throw conflict('Số chứng chỉ hành nghề này đang được một bác sĩ hoạt động khác sử dụng.', { licenseNo: 'Số chứng chỉ hành nghề đã tồn tại.' }, 'license_duplicate');
          }
          const vetApprovedAt = clock().toISOString();
          try {
            await adminModel.updateUserApproval(tx, { userId, providerId: null, approvedBy: adminId, approvedAt: vetApprovedAt });
          } catch (e) {
            if (e instanceof DuplicateError && e.field === 'licenseNo') {
              throw conflict('Số chứng chỉ hành nghề này đang được một bác sĩ hoạt động khác sử dụng.', { licenseNo: 'Số chứng chỉ hành nghề đã tồn tại.' }, 'license_duplicate');
            }
            throw e;
          }
          await adminModel.logAudit(tx, {
            actorUserId: adminId,
            action: 'approve_vet',
            targetType: 'user',
            targetId: userId,
            detail: null
          });
          return { id: userId, role: 'vet', status: 'active', providerId: null, approvedBy: adminId, approvedAt: vetApprovedAt };
        }

        const orgArea = (area !== undefined && area !== null && String(area).trim())
          ? String(area).trim()
          : (user.orgArea ? String(user.orgArea).trim() : null);

        if (!orgArea) {
          throw validation('Khu vực hoạt động (area) là bắt buộc khi phê duyệt đối tác.', { area: 'Khu vực hoạt động là bắt buộc.' });
        }

        if (orgArea.length > 100) {
          throw validation('Khu vực hoạt động (area) tối đa 100 ký tự.', { area: 'Khu vực hoạt động tối đa 100 ký tự.' });
        }

        // Tạo ProviderId không trùng lặp và <= 50 ký tự
        const baseSlug = slugifyOrgName(user.orgName);
        let chosenProviderId = null;

        for (let i = 1; i <= 1000; i++) {
          const candidate = makeCandidateId(baseSlug, i, 50);
          const exists = await adminModel.providerExists(tx, candidate);
          if (!exists) {
            chosenProviderId = candidate;
            break;
          }
        }

        if (!chosenProviderId) {
          throw conflict('Không thể sinh mã đối tác duy nhất cho cơ sở này.');
        }

        // Tạo dòng Providers
        await adminModel.insertProvider(tx, {
          providerId: chosenProviderId,
          name: user.orgName || 'Cơ sở đối tác',
          area: orgArea,
          type: user.orgType || 'clinic',
          isSample: false,
          isActive: true,
          licenseNo: user.orgLicenseNo || null,
          taxCode: user.orgTaxCode || null
        });

        const approvedAt = clock().toISOString();

        // Cập nhật Users
        await adminModel.updateUserApproval(tx, {
          userId,
          providerId: chosenProviderId,
          approvedBy: adminId,
          approvedAt
        });

        // Ghi AuditLog
        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'approve_provider',
          targetType: 'user',
          targetId: userId,
          detail: JSON.stringify({ providerId: chosenProviderId, area: orgArea, orgName: user.orgName })
        });

        return {
          id: userId,
          role: user.role,
          status: 'active',
          providerId: chosenProviderId,
          orgArea,
          approvedBy: adminId,
          approvedAt
        };
      });
      await emailAccountDecision(userId, approved.role, 'accountApproved');
      return approved;
    },

    async reject(adminId, userId, { reason } = {}) {
      const rejectReason = reason ? String(reason).trim() : '';
      if (!rejectReason) {
        throw validation('Lý do từ chối là bắt buộc.', { reason: 'Vui lòng cung cấp lý do từ chối.' });
      }
      if (rejectReason.length > 200) {
        throw validation('Lý do từ chối tối đa 200 ký tự.', { reason: 'Lý do từ chối tối đa 200 ký tự.' });
      }

      let rejectedVet = false;
      const result = await adminModel.transaction(async (tx) => {
        rejectedVet = false;
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng cần từ chối.');

        if (user.role === 'admin') {
          throw forbidden('Không thể thực hiện thao tác từ chối đối với quản trị viên.');
        }

        if (user.status !== 'pending') {
          throw conflict('Chỉ có thể từ chối tài khoản đang ở trạng thái chờ duyệt (pending).');
        }

        await adminModel.updateUserRejection(tx, {
          userId,
          rejectReason
        });

        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: user.role === 'vet' ? 'reject_vet' : 'reject_user',
          targetType: 'user',
          targetId: userId,
          detail: JSON.stringify({ reason: rejectReason })
        });

        rejectedVet = user.role === 'vet';
        return {
          id: userId,
          status: 'rejected',
          rejectReason
        };
      });
      if (rejectedVet) {
        // Phòng hờ: hồ sơ bị từ chối không giữ giấy tờ. Việc tệp lỗi không làm hỏng quyết định đã commit.
        try {
          await vetDocs.purgeVetDocuments(userId);
        } catch (_) {
          logger?.warn?.('vet_docs_purge_failed');
        }
      }
      await emailAccountDecision(userId, rejectedVet ? 'vet' : 'provider', 'accountRejected');
      return result;
    },

    async disable(adminId, userId) {
      if (String(adminId).toLowerCase() === String(userId).toLowerCase()) {
        throw forbidden('Quản trị viên không thể tự khóa tài khoản của chính mình.');
      }

      let suspendedProviderId = null;
      const result = await adminModel.transaction(async (tx) => {
        suspendedProviderId = null;
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng cần khóa.');

        if (user.status !== 'active') {
          throw conflict('Chỉ có thể khóa tài khoản đang hoạt động (active).');
        }

        if (user.role === 'admin') {
          const activeAdmins = await adminModel.countActiveAdmins(tx);
          if (activeAdmins <= 1) {
            throw forbidden('Không thể khóa quản trị viên active cuối cùng trong hệ thống.');
          }
        }

        await adminModel.updateUserStatus(tx, userId, 'disabled', true);

        if (user.role === 'provider' && user.providerId) {
          // Chỉ thông báo khi cơ sở THỰC SỰ chuyển từ hoạt động sang bị khóa (tài khoản thứ hai của cùng cơ sở không báo lại).
          const wasActive = await adminModel.isProviderActive(tx, user.providerId);
          await adminModel.disableProviderAndVets(tx, user.providerId);
          suspendedProviderId = wasActive ? user.providerId : null;
        }

        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'disable_user',
          targetType: 'user',
          targetId: userId,
          detail: JSON.stringify({ role: user.role, providerId: user.providerId })
        });

        return {
          id: userId,
          status: 'disabled'
        };
      });
      if (suspendedProviderId) {
        const stampSec = Math.floor(clock().getTime() / 1000);
        await notifier.guard(() => notifyFacilitySuspended(suspendedProviderId, stampSec));
      }
      return result;
    },

    async enable(adminId, userId) {
      return adminModel.transaction(async (tx) => {
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng cần mở khóa.');

        if (user.status !== 'disabled') {
          throw conflict('Chỉ có thể mở khóa tài khoản đang bị khóa (disabled).');
        }

        if (user.role === 'vet') {
          if (user.orgLicenseNo && await adminModel.findActiveVetByLicenseNo(tx, user.orgLicenseNo, userId)) {
            throw conflict('Số chứng chỉ hành nghề này đang được một bác sĩ hoạt động khác sử dụng.', { licenseNo: 'Số chứng chỉ hành nghề đã tồn tại.' }, 'license_duplicate');
          }
          // Bác sĩ độc lập (ProviderId NULL) không phụ thuộc cơ sở nào.
          if (user.providerId) {
            const providerActive = await adminModel.isProviderActive(tx, user.providerId);
            if (!providerActive) {
              throw conflict('Cơ sở của bác sĩ này đang bị khóa; hãy mở khóa cơ sở trước.');
            }
          }
        }

        await adminModel.updateUserStatus(tx, userId, 'active');

        if (user.role === 'provider' && user.providerId) {
          await adminModel.enableProviderOnly(tx, user.providerId);
        }

        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'enable_user',
          targetType: 'user',
          targetId: userId,
          detail: JSON.stringify({ role: user.role, providerId: user.providerId })
        });

        return {
          id: userId,
          status: 'active'
        };
      });
    },

    /** Tổng quan hệ thống: đếm bằng SQL, kèm cờ cấu hình RAG */
    async overview() {
      const counts = await adminModel.overview();
      return {
        ...counts,
        rag: { requireApproved: Boolean(config.rag.requireApproved) }
      };
    },

    /**
     * R2A — dự phòng khi chưa có SMTP: admin đặt MẬT KHẨU TẠM cho người dùng đang hoạt động.
     * Sinh 12 ký tự ngẫu nhiên (CSPRNG), băm bcrypt, bật mustChangePassword, thu hồi mọi phiên cũ (TokenVersion + 1),
     * vô hiệu hóa các liên kết đặt lại mật khẩu còn hiệu lực, ghi AuditLog (KHÔNG ghi mật khẩu).
     * Mật khẩu tạm được trả ĐÚNG MỘT LẦN trong phản hồi này. Không áp dụng cho chính admin gọi hay bất kỳ admin nào.
     */
    async setTempPassword(adminId, userId) {
      if (String(adminId).toLowerCase() === String(userId).toLowerCase()) {
        throw forbidden('Quản trị viên không thể tự đặt mật khẩu tạm cho chính mình. Hãy dùng chức năng đổi mật khẩu.');
      }
      const temporaryPassword = generateTempPassword(12);
      const passwordHash = await bcrypt.hash(temporaryPassword, config.bcryptCost);
      const now = clock().toISOString();
      await adminModel.transaction(async (tx) => {
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng.');
        if (user.role === 'admin') {
          throw forbidden('Không thể đặt mật khẩu tạm cho tài khoản quản trị viên.');
        }
        if (user.status !== 'active') {
          throw conflict('Chỉ có thể đặt mật khẩu tạm cho tài khoản đang hoạt động (active).', undefined, 'not_active');
        }
        await models.users.updatePassword(userId, passwordHash, true, tx);
        if (models.passwordResets) await models.passwordResets.invalidateOpenForUser(tx, userId, now);
        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'temp_password_set',
          targetType: 'user',
          targetId: userId,
          detail: JSON.stringify({ role: user.role })
        });
      });
      return { id: userId, temporaryPassword, mustChangePassword: true };
    },

    async setProviderParent(actorUser, id, input = {}) {
      if (!input || !Object.prototype.hasOwnProperty.call(input, 'parentProviderId')) {
        throw validation('Thiếu thông tin cơ sở cha.', { parentProviderId: 'Vui lòng truyền parentProviderId (chuỗi hoặc null).' });
      }
      const rawParent = input.parentProviderId;
      if (rawParent !== null && (typeof rawParent !== 'string' || !rawParent.trim())) {
        throw validation('Mã cơ sở cha không hợp lệ.', { parentProviderId: 'Mã cơ sở cha không hợp lệ.' });
      }
      const parentProviderId = rawParent === null ? null : rawParent.trim();

      const target = await adminModel.getProviderChainInfo(id);
      if (!target) throw notFound('Không tìm thấy cơ sở.');
      if (target.isSample) throw conflict('Cơ sở mẫu không tham gia chuỗi chi nhánh.', undefined, 'sample_provider');

      if (parentProviderId !== null) {
        if (parentProviderId === id) {
          throw validation('Cơ sở không thể tự làm chi nhánh của chính mình.', { parentProviderId: 'Không thể tự trỏ làm cơ sở cha.' });
        }
        const parent = await adminModel.getProviderChainInfo(parentProviderId);
        if (!parent) {
          throw validation('Cơ sở cha không tồn tại.', { parentProviderId: 'Cơ sở cha không tồn tại.' });
        }
        if (parent.isSample) {
          throw conflict('Cơ sở mẫu không tham gia chuỗi chi nhánh.', undefined, 'sample_provider');
        }
        if (parent.parentProviderId) {
          throw conflict('Chuỗi chi nhánh chỉ hỗ trợ tối đa 2 cấp.', undefined, 'chain_depth');
        }
        const ownBranches = await adminModel.listProviderBranches(id);
        if (ownBranches.length > 0) {
          throw conflict('Cơ sở đang có chi nhánh con, không thể trở thành chi nhánh của cơ sở khác.', undefined, 'chain_has_branches');
        }
      }
      const oldParent = target.parentProviderId;
      if (oldParent && parentProviderId === null && chainService) await chainService.assertCanUnlink(id);

      await models.transaction(async (tx) => {
        await adminModel.setProviderParent(id, parentProviderId, tx);
        await models.audit.log({
          actorUserId: actorUser.id,
          action: 'provider_set_parent',
          targetType: 'provider',
          targetId: id,
          detail: JSON.stringify({ parentProviderId })
        }, tx);
      });
      if (oldParent && chainService) await chainService.afterUnlink(id, oldParent, actorUser.id, true);

      const branches = await adminModel.listProviderBranches(id);
      return {
        providerId: id,
        parentProviderId,
        branches: branches.map((b) => ({ providerId: b.providerId, name: b.name }))
      };
    },

    async listProviders(query = {}) {
      const { page, limit } = parsePagination(query);
      const errors = {};
      let chain = 'all';
      if (query.chain !== undefined && query.chain !== '') {
        if (typeof query.chain !== 'string' || !CHAIN_FILTERS.includes(query.chain)) {
          errors.chain = 'Bộ lọc chuỗi không hợp lệ.';
        } else {
          chain = query.chain;
        }
      }
      let q;
      if (query.q !== undefined && query.q !== '') {
        if (typeof query.q !== 'string') errors.q = 'Từ khóa tìm kiếm không hợp lệ.';
        else if (query.q.trim().length > 100) errors.q = 'Từ khóa tìm kiếm tối đa 100 ký tự.';
        else q = query.q.trim() || undefined;
      }
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại bộ lọc.', errors);
      return adminModel.listProviders({ q, chain, page, limit });
    },

    /**
     * R5 Việc 3 — GET /admin/bookings (chỉ đọc). `limit` bị chặn ở 50 (parsePagination). Không trả email/SĐT khách,
     * ghi chú của khách hay lý do hủy do người dùng gõ (xem mapAdminBooking). Không ghi AuditLog cho danh sách.
     */
    async listBookings(query = {}) {
      const { page, limit, offset } = parsePagination(query, { defaultLimit: 20, maxLimit: 50 });
      const errors = {};
      const text = (v) => (typeof v === 'string' ? v.trim() : v);
      const filters = {};
      const status = text(query.status);
      if (status !== undefined && status !== '') {
        if (typeof status !== 'string' || !VALID_BOOKING_STATUSES.has(status)) errors.status = 'Trạng thái lịch hẹn không hợp lệ.';
        else filters.status = status;
      }
      const providerId = text(query.providerId);
      if (providerId !== undefined && providerId !== '') {
        if (typeof providerId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,49}$/.test(providerId)) errors.providerId = 'Mã cơ sở không hợp lệ.';
        else filters.providerId = providerId;
      }
      for (const key of ['from', 'to']) {
        const v = text(query[key]);
        if (v === undefined || v === '') continue;
        if (typeof v !== 'string' || !isValidYmd(v)) errors[key] = 'Ngày không hợp lệ (YYYY-MM-DD).';
        else filters[key] = v;
      }
      if (filters.from && filters.to && filters.from > filters.to) errors.to = 'Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.';
      const q = text(query.q);
      if (q !== undefined && q !== '') {
        if (typeof q !== 'string') errors.q = 'Từ khóa tìm kiếm không hợp lệ.';
        else if (q.length > 100) errors.q = 'Từ khóa tìm kiếm tối đa 100 ký tự.';
        else filters.q = q;
      }
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại bộ lọc.', errors);
      const { rows, total } = await models.bookings.listForAdmin(filters, { offset, limit });
      return { items: rows, meta: buildMeta({ page, limit, total }) };
    },

    /**
     * R5 Việc 3 — GET /admin/bookings/:id. Mỗi lần xem ghi AuditLog (id admin + id lịch, `detail` = null, không nội dung).
     * Ghi nhật ký TRƯỚC khi trả dữ liệu: ghi lỗi thì không trả chi tiết (không có lượt xem nào thiếu dấu vết).
     */
    async getBooking(adminId, bookingId) {
      const booking = await models.bookings.getForAdmin(bookingId);
      if (!booking) throw notFound('Không tìm thấy lịch hẹn.');
      await models.audit.log({ actorUserId: adminId, action: 'admin_booking_view', targetType: 'booking', targetId: booking.id, detail: null });
      return { booking };
    },

    async listProviderBranches(id) {
      const target = await adminModel.getProviderChainInfo(id);
      if (!target) throw notFound('Không tìm thấy cơ sở.');
      return adminModel.listProviderBranches(id);
    },

    async approveLicenseRenewal(adminId, userId, input = {}) {
      const expiresOn = input && typeof input.expiresOn === 'string' ? input.expiresOn.trim() : '';
      if (!expiresOn || !isValidYmd(expiresOn)) {
        throw validation('Ngày hết hạn xác nhận không hợp lệ (YYYY-MM-DD).', { expiresOn: 'Ngày hết hạn không hợp lệ.' });
      }
      let replacedKey = null;
      const result = await adminModel.transaction(async (tx) => {
        replacedKey = null;
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng.');
        if (user.role !== 'vet') {
          throw new AppError(400, 'invalid_role', 'Chỉ áp dụng cho tài khoản bác sĩ.');
        }
        if (!user.pendingLicenseExpiresOn) {
          throw conflict('Bác sĩ không có yêu cầu gia hạn chứng chỉ hành nghề đang chờ.', undefined, 'no_pending_renewal');
        }
        if (user.pendingLicenseExpiresOn !== expiresOn) {
          throw conflict('Yêu cầu gia hạn đã thay đổi. Vui lòng tải lại dữ liệu.', undefined, 'renewal_changed');
        }
        const ok = await adminModel.approveLicenseRenewal(tx, userId, expiresOn);
        if (!ok) {
          throw conflict('Yêu cầu gia hạn đã thay đổi. Vui lòng tải lại dữ liệu.', undefined, 'renewal_changed');
        }
        // Tệp CCHN mới thay tệp CCHN cũ trong CÙNG transaction (yêu cầu cũ tạo trước migration 021 không có tệp).
        const promoted = await vetDocs.promoteRenewalTx(tx, userId, clock().toISOString());
        replacedKey = promoted.replacedKey;
        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'vet_license_renew_ok',
          targetType: 'user',
          targetId: userId,
          detail: null
        });
        return { id: userId, licenseExpiresOn: expiresOn, pendingLicenseExpiresOn: null };
      });
      await vetDocs.removeFilesQuietly([replacedKey]);
      await notifier.send([userId], {
        type: NT.VETDOC_RENEWAL_APPROVED,
        params: { expiresText: formatDate(expiresOn) },
        dedupeKey: `vetdoc:${userId}:renewal_approved:${Math.floor(clock().getTime() / 1000)}`
      }, { actorUserId: adminId });
      return result;
    },

    async rejectLicenseRenewal(adminId, userId) {
      let removedKey = null;
      const result = await adminModel.transaction(async (tx) => {
        removedKey = null;
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng.');
        if (user.role !== 'vet') {
          throw new AppError(400, 'invalid_role', 'Chỉ áp dụng cho tài khoản bác sĩ.');
        }
        if (!user.pendingLicenseExpiresOn) {
          throw conflict('Bác sĩ không có yêu cầu gia hạn chứng chỉ hành nghề đang chờ.', undefined, 'no_pending_renewal');
        }
        const ok = await adminModel.rejectLicenseRenewal(tx, userId);
        if (!ok) {
          throw conflict('Yêu cầu gia hạn đã thay đổi. Vui lòng tải lại dữ liệu.', undefined, 'no_pending_renewal');
        }
        const dropped = await vetDocs.dropRenewalTx(tx, userId);
        removedKey = dropped.removedKey;
        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'vet_license_renew_no',
          targetType: 'user',
          targetId: userId,
          detail: null
        });
        return { id: userId, pendingLicenseExpiresOn: null };
      });
      await vetDocs.removeFilesQuietly([removedKey]);
      await notifier.send([userId], {
        type: NT.VETDOC_RENEWAL_REJECTED,
        dedupeKey: `vetdoc:${userId}:renewal_rejected:${Math.floor(clock().getTime() / 1000)}`
      }, { actorUserId: adminId });
      return result;
    },

    async updateVetLicense(adminId, userId, input = {}) {
      const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      const errors = {};
      const patch = {};
      const changedFields = [];
      const todayYmd = nowInTz(clock(), config.timezone).date;
      const maxYmd = `${Number(todayYmd.slice(0, 4)) + 15}${todayYmd.slice(4) === '-02-29' ? '-02-28' : todayYmd.slice(4)}`;

      if (src.licenseNo !== undefined) {
        const lic = parseLegalField('licenseNo', src.licenseNo, errors);
        if (!errors.licenseNo) {
          if (!lic) errors.licenseNo = 'Số chứng chỉ hành nghề không được để trống.';
          else { patch.licenseNo = lic; changedFields.push('licenseNo'); }
        }
      }
      if (src.licenseExpiresOn !== undefined) {
        const exp = typeof src.licenseExpiresOn === 'string' ? src.licenseExpiresOn.trim() : '';
        if (!exp || !isValidYmd(exp)) {
          errors.licenseExpiresOn = 'Ngày hết hạn chứng chỉ hành nghề không hợp lệ (YYYY-MM-DD).';
        } else if (exp > maxYmd) {
          errors.licenseExpiresOn = 'Ngày hết hạn không được vượt quá 15 năm kể từ hôm nay.';
        } else {
          patch.licenseExpiresOn = exp;
          changedFields.push('licenseExpiresOn');
        }
      }
      if (!Object.keys(errors).length && !changedFields.length) {
        errors.body = 'Vui lòng cung cấp ít nhất một trường cần cập nhật (licenseNo hoặc licenseExpiresOn).';
      }
      if (Object.keys(errors).length) {
        throw validation(errors.body || 'Vui lòng kiểm tra lại các trường được đánh dấu.', errors);
      }

      return adminModel.transaction(async (tx) => {
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng.');
        if (user.role !== 'vet') {
          throw new AppError(400, 'invalid_role', 'Chỉ áp dụng cho tài khoản bác sĩ.');
        }
        if (patch.licenseNo !== undefined && user.status === 'active') {
          if (await adminModel.findActiveVetByLicenseNo(tx, patch.licenseNo, userId)) {
            throw conflict('Số chứng chỉ hành nghề này đang được một bác sĩ hoạt động khác sử dụng.', { licenseNo: 'Số chứng chỉ hành nghề đã tồn tại.' }, 'license_duplicate');
          }
        }
        try {
          await adminModel.updateVetLicense(tx, userId, patch);
        } catch (e) {
          if (e instanceof DuplicateError && e.field === 'licenseNo') {
            throw conflict('Số chứng chỉ hành nghề này đang được một bác sĩ hoạt động khác sử dụng.', { licenseNo: 'Số chứng chỉ hành nghề đã tồn tại.' }, 'license_duplicate');
          }
          throw e;
        }
        await adminModel.logAudit(tx, {
          actorUserId: adminId,
          action: 'vet_license_fix',
          targetType: 'user',
          targetId: userId,
          detail: JSON.stringify({ fields: changedFields })
        });
        return {
          id: userId,
          licenseNo: patch.licenseNo ?? user.orgLicenseNo,
          licenseExpiresOn: patch.licenseExpiresOn ?? user.orgLicenseExpiresOn
        };
      });
    }
  };
}

module.exports = { createAdminService, slugifyOrgName, makeCandidateId };
