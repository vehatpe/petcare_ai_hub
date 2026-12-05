'use strict';
const { notFound, conflict, validation, forbidden, AppError } = require('../utils/errors');
const { parsePagination } = require('../utils/pagination');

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

function createAdminService({ models, config, storageService, clock = () => new Date() }) {
  const adminModel = models.admin;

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
      return adminModel.listUsers({
        status: query.status ? String(query.status).trim() : undefined,
        role: query.role ? String(query.role).trim() : undefined,
        q: query.q ? String(query.q).trim() : undefined,
        page,
        limit
      });
    },

    async approve(adminId, userId, { area } = {}) {
      return adminModel.transaction(async (tx) => {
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
          const vetApprovedAt = clock().toISOString();
          await adminModel.updateUserApproval(tx, { userId, providerId: null, approvedBy: adminId, approvedAt: vetApprovedAt });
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
    },

    async reject(adminId, userId, { reason } = {}) {
      const rejectReason = reason ? String(reason).trim() : '';
      if (!rejectReason) {
        throw validation('Lý do từ chối là bắt buộc.', { reason: 'Vui lòng cung cấp lý do từ chối.' });
      }
      if (rejectReason.length > 200) {
        throw validation('Lý do từ chối tối đa 200 ký tự.', { reason: 'Lý do từ chối tối đa 200 ký tự.' });
      }

      return adminModel.transaction(async (tx) => {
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

        return {
          id: userId,
          status: 'rejected',
          rejectReason
        };
      });
    },

    async disable(adminId, userId) {
      if (String(adminId).toLowerCase() === String(userId).toLowerCase()) {
        throw forbidden('Quản trị viên không thể tự khóa tài khoản của chính mình.');
      }

      return adminModel.transaction(async (tx) => {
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
          await adminModel.disableProviderAndVets(tx, user.providerId);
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
    },

    async enable(adminId, userId) {
      return adminModel.transaction(async (tx) => {
        const user = await adminModel.getUserForUpdate(tx, userId);
        if (!user) throw notFound('Không tìm thấy người dùng cần mở khóa.');

        if (user.status !== 'disabled') {
          throw conflict('Chỉ có thể mở khóa tài khoản đang bị khóa (disabled).');
        }

        if (user.role === 'vet') {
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

    async listProviderBranches(id) {
      const target = await adminModel.getProviderChainInfo(id);
      if (!target) throw notFound('Không tìm thấy cơ sở.');
      return adminModel.listProviderBranches(id);
    }
  };
}

module.exports = { createAdminService, slugifyOrgName, makeCandidateId };
