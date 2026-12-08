'use strict';
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { AppError, DuplicateError, validation, conflict, notFound } = require('../utils/errors');
const { validateRegister, validateProfileUpdate, validateChangePassword, normalizePhone } = require('../utils/validators');
const { assertImage } = require('../utils/file-sniff');
const { nowInTz } = require('../utils/time');
const { licenseStatus } = require('../utils/vet-license');
const { missingForLinkRequest } = require('../utils/vet-documents');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { NOTIFICATION_TYPES: NT } = require('../utils/notification-types');

async function removeQuietly(storageService, logger, publicId, context) {
  if (!publicId || !storageService?.remove) return;
  try {
    await storageService.remove(publicId);
  } catch (err) {
    logger?.warn?.(`storage_remove_failed:${context}`, err?.message || 'unknown_error');
  }
}

const DUP_MSG = {
  email: ['Email này đã được đăng ký.', 'Email này đã có tài khoản. Hãy đăng nhập hoặc dùng email khác.'],
  phone: ['Số điện thoại này đã được đăng ký.', 'Số điện thoại này đã có tài khoản. Hãy đăng nhập hoặc dùng số khác.']
};

function toPublicUser(u) {
  const out = {
    id: u.id,
    role: u.role,
    status: u.status,
    fullName: u.fullName,
    email: u.email,
    phone: u.phone,
    providerId: u.providerId || null,
    mustChangePassword: Boolean(u.mustChangePassword),
    avatarUrl: u.avatarUrl || null
  };
  if (u.orgName) out.orgName = u.orgName;
  if (u.orgType) out.orgType = u.orgType;
  if (u.orgArea) out.orgArea = u.orgArea;
  out.createdAt = u.createdAt;
  return out;
}

function toSelfUser(u, { todayYmd = nowInTz(new Date(), 'Asia/Ho_Chi_Minh').date, expiringDays, documents = [] } = {}) {
  const out = toPublicUser(u);
  if (u.role === 'vet') {
    // Chỉ { type, updatedAt }: tuyệt đối không lộ khóa tệp / đường dẫn / mime nội bộ.
    const docs = (documents || []).map((d) => ({ type: d.type, updatedAt: d.updatedAt }));
    const missing = missingForLinkRequest(u, docs.map((d) => d.type));
    out.vetProfile = {
      licenseNo: u.orgLicenseNo || null,
      licenseExpiresOn: u.orgLicenseExpiresOn || null,
      licenseStatus: licenseStatus(u.orgLicenseExpiresOn, todayYmd, expiringDays),
      pendingLicenseExpiresOn: u.pendingLicenseExpiresOn || null,
      area: u.orgArea || null,
      specialty: u.specialty || null,
      qualifications: u.qualifications || null,
      experienceYears: u.experienceYears !== undefined && u.experienceYears !== null ? Number(u.experienceYears) : null,
      bio: u.bio || null,
      documents: docs,
      profileComplete: missing.length === 0,
      missing
    };
  }
  return out;
}

function createAuthService({ models, config, storageService, logger = console, clock = () => new Date(), notificationService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  // Used to keep timing similar when the account does not exist.
  const dummyHash = bcrypt.hashSync('not-a-real-password-1', config.bcryptCost);

  const sign = (user, remember) =>
    jwt.sign(
      { role: user.role, tv: user.tokenVersion !== undefined && user.tokenVersion !== null ? Number(user.tokenVersion) : 0 },
      config.jwtSecret,
      { algorithm: 'HS256', subject: user.id, expiresIn: remember ? '30d' : '1d' }
    );

  const dupError = (field) => conflict(DUP_MSG[field][0], { [field]: DUP_MSG[field][1] }, 'duplicate');

  /** DTO của chính người dùng; với bác sĩ có thêm danh sách giấy tờ (một truy vấn). */
  async function getSelfUser(u) {
    const base = { todayYmd: nowInTz(clock(), config.timezone).date, expiringDays: config.vetLicenseExpiringDays };
    if (!u || u.role !== 'vet') return toSelfUser(u, base);
    const documents = await models.vetDocuments.listTypesByVet(u.id);
    return toSelfUser(u, { ...base, documents });
  }

  return {
    toPublicUser,
    getSelfUser,

    async register(input) {
      const todayYmd = nowInTz(clock(), config.timezone).date;
      const { errors, value } = validateRegister(input || {}, { todayYmd });
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại các trường được đánh dấu.', errors);
      if (await models.users.findByEmail(value.email)) throw dupError('email');
      if (await models.users.findByPhone(value.phone)) throw dupError('phone');

      const user = {
        id: crypto.randomUUID(),
        role: value.role,
        status: value.role === 'customer' ? 'active' : 'pending',
        fullName: value.fullName,
        email: value.email,
        phone: value.phone,
        passwordHash: await bcrypt.hash(value.password, config.bcryptCost),
        orgName: value.role === 'provider' ? value.orgName : null,
        orgType: value.role === 'provider' ? value.orgType : null,
        orgArea: value.role !== 'customer' ? value.orgArea : null,
        orgLicenseNo: value.role !== 'customer' ? value.licenseNo : null,
        orgLicenseExpiresOn: value.role === 'vet' ? value.licenseExpiresOn : null,
        orgTaxCode: value.role === 'provider' ? value.taxCode : null,
        createdAt: clock().toISOString()
      };
      try {
        await models.users.create(user);
      } catch (e) {
        if (e instanceof DuplicateError) throw dupError(e.field);
        throw e;
      }
      // F6-C (sau commit, best-effort): hồ sơ bác sĩ/cơ sở mới chờ duyệt → mọi admin đang hoạt động.
      if (user.status === 'pending') {
        await notifier.guard(async () => {
          const ids = await models.notifications.listUserIdsByRole('admin');
          await notifier.send(ids, {
            type: NT.VET_REGISTERED,
            params: { kind: user.role === 'vet' ? 'vet' : 'provider', subjectName: user.role === 'provider' ? user.orgName : user.fullName },
            dedupeKey: `register:${user.id}`
          });
        });
      }
      return { user: toPublicUser(user), token: user.status === 'active' ? sign(user, input.remember !== false) : null };
    },

    async login(input) {
      const identifier = String((input && input.identifier) || '').trim();
      const password = String((input && input.password) || '');
      const errors = {};
      if (!identifier) errors.identifier = 'Vui lòng nhập email hoặc số điện thoại.';
      if (!password) errors.password = 'Vui lòng nhập mật khẩu.';
      if (Object.keys(errors).length) throw validation('Vui lòng nhập đủ thông tin đăng nhập.', errors);

      const phone = normalizePhone(identifier);
      let user = await models.users.findByEmail(identifier.toLowerCase());
      if (!user && phone) user = await models.users.findByPhone(phone);
      const generic = new AppError(401, 'credentials', 'Email/số điện thoại hoặc mật khẩu chưa đúng. Vui lòng thử lại.');
      if (!user) { await bcrypt.compare(password, dummyHash); throw generic; }
      if (!(await bcrypt.compare(password, user.passwordHash))) throw generic;
      if (user.status === 'pending') {
        if (user.role === 'vet') {
          throw new AppError(403, 'pending', 'Tài khoản bác sĩ của bạn đang chờ quản trị viên phê duyệt. Chúng tôi sẽ liên hệ qua email hoặc số điện thoại đã đăng ký.');
        }
        throw new AppError(403, 'pending', 'Tài khoản đối tác của bạn đang chờ quản trị viên phê duyệt. Chúng tôi sẽ liên hệ qua email hoặc số điện thoại đã đăng ký.');
      }
      if (user.status === 'rejected') {
        const detail = user.rejectReason ? ` Lý do: ${user.rejectReason}` : '';
        if (user.role === 'vet') throw new AppError(403, 'rejected', `Hồ sơ bác sĩ đã bị từ chối.${detail}`);
        throw new AppError(403, 'rejected', `Hồ sơ đối tác đã bị từ chối.${detail}`);
      }
      if (user.status === 'disabled') {
        throw new AppError(403, 'disabled', 'Tài khoản đã bị tạm khóa. Vui lòng liên hệ quản trị viên hoặc hotline để được hỗ trợ.');
      }
      if (user.status !== 'active') {
        throw new AppError(403, 'disabled', 'Tài khoản này hiện không thể đăng nhập. Vui lòng liên hệ hotline để được hỗ trợ.');
      }
      return { user: toPublicUser(user), token: sign(user, Boolean(input.remember)) };
    },

    async changePassword(userId, input) {
      const { errors, value } = validateChangePassword(input || {});
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại thông tin đổi mật khẩu.', errors);

      const user = await models.users.findById(userId);
      if (!user) throw new AppError(401, 'unauthenticated', 'Tài khoản không tồn tại.');

      const match = await bcrypt.compare(value.currentPassword, user.passwordHash);
      if (!match) {
        throw validation('Mật khẩu hiện tại chưa chính xác.', { currentPassword: 'Mật khẩu hiện tại không đúng.' });
      }

      const newHash = await bcrypt.hash(value.newPassword, config.bcryptCost);
      await models.users.updatePassword(userId, newHash, false);

      const updatedUser = await models.users.findById(userId);
      const newToken = sign(updatedUser, false);
      return { user: toPublicUser(updatedUser), token: newToken };
    },

    /** PUT /auth/me — cập nhật hồ sơ của chính mình; vet được cập nhật thêm chuyên môn & xin gia hạn CCHN. */
    async updateProfile(userId, input) {
      const current = await models.users.findById(userId);
      if (!current) throw notFound('Không tìm thấy tài khoản.');
      const todayYmd = nowInTz(clock(), config.timezone).date;
      const { errors, value } = validateProfileUpdate(input, {
        role: current.role,
        todayYmd,
        currentExpiresOn: current.orgLicenseExpiresOn
      });
      if (Object.keys(errors).length) {
        throw validation(
          errors.body ? errors.body : 'Vui lòng kiểm tra lại các trường được đánh dấu.',
          errors
        );
      }
      const updatePayload = { ...value };
      if (updatePayload.pendingLicenseExpiresOn !== undefined) {
        updatePayload.pendingLicenseRequestedAt = clock().toISOString();
      }
      let renewalRequested = false;
      try {
        await models.transaction(async (tx) => {
          renewalRequested = false;
          if (updatePayload.pendingLicenseExpiresOn !== undefined) {
            // Gia hạn CCHN BẮT BUỘC kèm tệp mới (loại license_renewal). Khóa dòng bác sĩ rồi mới kiểm để không
            // chạy đua với thao tác xóa tệp gia hạn.
            const vet = await models.vetDocuments.lockVet(tx, userId);
            const renewal = vet ? await models.vetDocuments.getRef(userId, 'license_renewal', tx) : null;
            if (!renewal) {
              const msg = 'Vui lòng tải tệp CCHN mới trước khi xin gia hạn.';
              throw new AppError(422, 'renewal_document_required', msg, { licenseExpiresOn: msg });
            }
          }
          const res = await models.users.updateProfile(tx, userId, updatePayload);
          if (!res) throw notFound('Không tìm thấy tài khoản.');
          if (!res.changed) return;
          const profileFields = res.fields.filter((f) => f !== 'pendingLicenseExpiresOn');
          if (profileFields.length) {
            // Chỉ ghi TÊN trường đã đổi — không ghi dữ liệu cá nhân
            await models.audit.log({
              actorUserId: userId,
              action: 'profile_updated',
              targetType: 'user',
              targetId: userId,
              detail: JSON.stringify({ fields: profileFields })
            }, tx);
          }
          if (res.renewalRequested) {
            renewalRequested = true;
            await models.audit.log({
              actorUserId: userId,
              action: 'vet_license_renew_req',
              targetType: 'user',
              targetId: userId,
              detail: null
            }, tx);
          }
        });
      } catch (err) {
        if (err instanceof DuplicateError) throw dupError(err.field);
        throw err;
      }
      // F6-C (sau commit, best-effort): chỉ khi yêu cầu gia hạn thật sự được ghi nhận lần này.
      if (renewalRequested) {
        await notifier.guard(async () => {
          const ids = await models.notifications.listUserIdsByRole('admin');
          await notifier.send(ids, {
            type: NT.VETDOC_RENEWAL_SUBMITTED,
            params: { vetName: current.fullName, vetId: userId },
            dedupeKey: `vetdoc:${userId}:renewal_submitted:${Math.floor(clock().getTime() / 1000)}`
          }, { actorUserId: userId });
        });
      }
      const updatedUser = await models.users.findById(userId);
      return { user: await getSelfUser(updatedUser) };
    },

    async setAvatar(userId, buffer) {
      const { ext } = assertImage(buffer);
      const uploaded = await storageService.upload(buffer, { folder: 'avatars', ext });
      let res;
      try {
        res = await models.transaction(async (tx) => {
          const updated = await models.users.setAvatar(tx, userId, uploaded);
          if (!updated) throw notFound('Không tìm thấy tài khoản.');
          await models.audit.log({
            actorUserId: userId,
            action: 'avatar_set',
            targetType: 'user',
            targetId: userId,
            detail: JSON.stringify({ ext })
          }, tx);
          return updated;
        });
      } catch (err) {
        await removeQuietly(storageService, logger, uploaded.publicId, 'avatar_set_rollback');
        throw err;
      }
      if (res.previousPublicId && res.previousPublicId !== uploaded.publicId) {
        await removeQuietly(storageService, logger, res.previousPublicId, 'avatar_set_cleanup');
      }
      const updatedUser = await models.users.findById(userId);
      return { user: toPublicUser(updatedUser) };
    },

    async clearAvatar(userId) {
      const res = await models.transaction(async (tx) => {
        const cleared = await models.users.clearAvatar(tx, userId);
        if (!cleared) throw notFound('Không tìm thấy tài khoản.');
        await models.audit.log({
          actorUserId: userId,
          action: 'avatar_clear',
          targetType: 'user',
          targetId: userId
        }, tx);
        return cleared;
      });
      if (res.previousPublicId) {
        await removeQuietly(storageService, logger, res.previousPublicId, 'avatar_clear_cleanup');
      }
      const updatedUser = await models.users.findById(userId);
      return { user: toPublicUser(updatedUser) };
    }
  };
}

module.exports = { createAuthService, toPublicUser };
