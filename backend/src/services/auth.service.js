'use strict';
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { AppError, DuplicateError, validation, conflict, notFound } = require('../utils/errors');
const { validateRegister, validateProfileUpdate, validateChangePassword, normalizePhone } = require('../utils/validators');
const { assertImage } = require('../utils/file-sniff');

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

function createAuthService({ models, config, storageService, logger = console, clock = () => new Date() }) {
  // Used to keep timing similar when the account does not exist.
  const dummyHash = bcrypt.hashSync('not-a-real-password-1', config.bcryptCost);

  const sign = (user, remember) =>
    jwt.sign(
      { role: user.role, tv: user.tokenVersion !== undefined && user.tokenVersion !== null ? Number(user.tokenVersion) : 0 },
      config.jwtSecret,
      { algorithm: 'HS256', subject: user.id, expiresIn: remember ? '30d' : '1d' }
    );

  const dupError = (field) => conflict(DUP_MSG[field][0], { [field]: DUP_MSG[field][1] }, 'duplicate');

  return {
    toPublicUser,

    async register(input) {
      const { errors, value } = validateRegister(input || {});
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
        orgTaxCode: value.role === 'provider' ? value.taxCode : null,
        createdAt: clock().toISOString()
      };
      try {
        await models.users.create(user);
      } catch (e) {
        if (e instanceof DuplicateError) throw dupError(e.field);
        throw e;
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

    /** PUT /auth/me — chỉ họ tên và SĐT của chính mình; không đổi TokenVersion, không cấp token mới. */
    async updateProfile(userId, input) {
      const { errors, value } = validateProfileUpdate(input);
      if (Object.keys(errors).length) {
        throw validation(
          errors.body ? errors.body : 'Vui lòng kiểm tra lại các trường được đánh dấu.',
          errors
        );
      }
      try {
        await models.transaction(async (tx) => {
          const res = await models.users.updateProfile(tx, userId, value);
          if (!res) throw notFound('Không tìm thấy tài khoản.');
          if (!res.changed) return;
          // Chỉ ghi TÊN trường đã đổi — không ghi họ tên/SĐT (dữ liệu cá nhân)
          await models.audit.log({
            actorUserId: userId,
            action: 'profile_updated',
            targetType: 'user',
            targetId: userId,
            detail: JSON.stringify({ fields: res.fields })
          }, tx);
        });
      } catch (err) {
        if (err instanceof DuplicateError) throw dupError(err.field);
        throw err;
      }
      const updatedUser = await models.users.findById(userId);
      return { user: toPublicUser(updatedUser) };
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
