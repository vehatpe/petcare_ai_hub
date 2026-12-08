'use strict';
const { AppError, notFound, forbidden, conflict } = require('../utils/errors');
const { assertAllowed } = require('../utils/file-sniff');
const { DELETABLE_DOC_TYPES, PUBLIC_TO_FACILITY, isDocType } = require('../utils/vet-documents');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { NOTIFICATION_TYPES: NT } = require('../utils/notification-types');

const DOC_MIMES = ['application/pdf', 'image/png', 'image/jpeg'];
const MIME_TO_EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };
const FOLDER = 'vet-docs';
const NOT_FOUND_MSG = 'Không tìm thấy tệp giấy tờ.';

/**
 * Hồ sơ giấy tờ chính thức của bác sĩ (tệp RIÊNG TƯ, bảng dbo.Vet_Documents).
 *
 * Quy tắc tệp: ghi tệp mới → upsert dòng DB (cùng transaction với audit) → xóa tệp cũ best-effort NGOÀI
 * transaction; DB lỗi thì xóa tệp mới vừa ghi. Không gọi dịch vụ ngoài bên trong transaction.
 * Audit chỉ ghi `{ type }` — không bao giờ ghi tên tệp gốc, khóa tệp, số CCHN.
 */
function createVetDocumentService({ models, storageService, clock = () => new Date(), logger = null, notificationService = null }) {
  const docModel = models.vetDocuments;
  const notifier = createSafeNotifier({ models, notificationService });

  const toDto = (list) => (list || []).map((d) => ({ type: d.type, updatedAt: d.updatedAt }));

  async function removeFilesQuietly(keys) {
    for (const key of keys || []) {
      if (!key) continue;
      try {
        await storageService.removePrivate(key);
      } catch (_) {
        logger?.warn?.('vet_doc_file_cleanup_failed');
      }
    }
  }

  /** Đọc nội dung tệp. Tệp thất lạc/đọc lỗi → 404 rõ ràng (không 500); lỗi hạ tầng lưu trữ (502) giữ nguyên. */
  async function readFile(ref) {
    let buffer;
    try {
      buffer = await storageService.readPrivate(ref.key);
    } catch (err) {
      if (err && err.name === 'AppError' && err.status !== 404) throw err;
      throw notFound('Không tìm thấy tệp giấy tờ trên hệ thống lưu trữ. Vui lòng tải lên lại.');
    }
    return { buffer, mime: ref.mime, ext: MIME_TO_EXT[ref.mime] || 'bin' };
  }

  function assertOwnVet(vetUser) {
    if (!vetUser || vetUser.role !== 'vet') {
      throw forbidden('Chỉ bác sĩ mới có quyền quản lý hồ sơ giấy tờ này.');
    }
    if (vetUser.status !== 'active') {
      throw forbidden('Tài khoản bác sĩ chưa được kích hoạt hoặc đang bị khóa.');
    }
  }

  return {
    toDto,
    removeFilesQuietly,

    /** PUT /vet/profile/documents/:type — thêm hoặc thay tệp của chính mình. */
    async upload(vetUser, type, file) {
      assertOwnVet(vetUser);
      if (!isDocType(type)) throw notFound(NOT_FOUND_MSG);
      const detected = assertAllowed(file?.buffer, DOC_MIMES);
      const { key: newKey } = await storageService.putPrivate(file.buffer, { folder: FOLDER, ext: detected.ext });
      const at = clock().toISOString();
      let prevKey = null;
      try {
        await models.transaction(async (tx) => {
          prevKey = null;
          const vet = await docModel.lockVet(tx, vetUser.id);
          if (!vet || vet.role !== 'vet' || vet.status !== 'active') {
            throw forbidden('Tài khoản bác sĩ chưa được kích hoạt hoặc đang bị khóa.');
          }
          // Yêu cầu gia hạn đang chờ đã gắn với tệp admin sẽ xem: không cho thay tệp gia hạn (loại khác vẫn thay được).
          if (type === 'license_renewal' && vet.pendingLicenseExpiresOn) {
            throw conflict(
              'Đang có yêu cầu gia hạn chờ duyệt nên không thể thay tệp gia hạn.',
              undefined,
              'renewal_pending'
            );
          }
          const prev = await docModel.upsert(tx, vetUser.id, type, { key: newKey, mime: detected.mime, at });
          prevKey = prev ? prev.key : null;
          await models.audit.log({
            actorUserId: vetUser.id,
            action: 'vet_doc_upload',
            targetType: 'user',
            targetId: vetUser.id,
            detail: JSON.stringify({ type })
          }, tx);
        });
      } catch (err) {
        await removeFilesQuietly([newKey]);
        throw err;
      }
      if (prevKey && prevKey !== newKey) await removeFilesQuietly([prevKey]);
      // F6-C: CCHN đã có và vừa bị THAY → cơ sở đang liên kết `active` xem lại hồ sơ (sau commit, best-effort).
      if (type === 'practice_license' && prevKey) {
        await notifier.guard(async () => {
          const ids = await models.notifications.listProviderUserIdsLinkedToVet(vetUser.id);
          await notifier.send(ids, {
            type: NT.VETDOC_PRACTICE_LICENSE_REPLACED,
            params: { vetName: vetUser.fullName, vetId: vetUser.id },
            dedupeKey: `vetdoc:${vetUser.id}:practice_license:${Math.floor(clock().getTime() / 1000)}`
          }, { actorUserId: vetUser.id });
        });
      }
      return { type, updatedAt: at };
    },

    /** GET /vet/profile/documents/:type — tải tệp của CHÍNH MÌNH. */
    async getOwn(vetUser, type) {
      assertOwnVet(vetUser);
      if (!isDocType(type)) throw notFound(NOT_FOUND_MSG);
      const ref = await docModel.getRef(vetUser.id, type);
      if (!ref) throw notFound('Bạn chưa tải tệp này.');
      return readFile(ref);
    },

    /** DELETE /vet/profile/documents/:type — chỉ `other` và `license_renewal`. */
    async remove(vetUser, type) {
      assertOwnVet(vetUser);
      if (!isDocType(type)) throw notFound(NOT_FOUND_MSG);
      if (!DELETABLE_DOC_TYPES.includes(type)) {
        const msg = 'Giấy tờ bắt buộc chỉ có thể thay thế, không thể xóa.';
        throw new AppError(422, 'document_required', msg, { type: msg });
      }
      let prevKey = null;
      await models.transaction(async (tx) => {
        prevKey = null;
        const vet = await docModel.lockVet(tx, vetUser.id);
        if (!vet || vet.role !== 'vet' || vet.status !== 'active') {
          throw forbidden('Tài khoản bác sĩ chưa được kích hoạt hoặc đang bị khóa.');
        }
        if (type === 'license_renewal' && vet.pendingLicenseExpiresOn) {
          throw conflict(
            'Đang có yêu cầu gia hạn chờ duyệt nên không thể xóa tệp gia hạn.',
            undefined,
            'renewal_pending'
          );
        }
        const prev = await docModel.remove(tx, vetUser.id, type);
        if (!prev) return;
        prevKey = prev.key;
        await models.audit.log({
          actorUserId: vetUser.id,
          action: 'vet_doc_clear',
          targetType: 'user',
          targetId: vetUser.id,
          detail: JSON.stringify({ type })
        }, tx);
      });
      if (prevKey) await removeFilesQuietly([prevKey]);
      return { type, removed: Boolean(prevKey) };
    },

    /** GET /admin/users/:id/vet-documents/:type — admin xem mọi loại; mỗi lượt xem có audit. */
    async adminGet(adminUser, vetId, type) {
      if (!isDocType(type)) throw notFound(NOT_FOUND_MSG);
      const vet = await models.users.findById(vetId);
      if (!vet || vet.role !== 'vet') throw notFound('Không tìm thấy bác sĩ.');
      const ref = await docModel.getRef(vetId, type);
      if (!ref) throw notFound('Bác sĩ chưa tải tệp này.');
      const file = await readFile(ref);
      await models.audit.log({
        actorUserId: adminUser.id,
        action: 'vet_doc_viewed',
        targetType: 'user',
        targetId: vetId,
        detail: JSON.stringify({ type })
      });
      return file;
    },

    /**
     * GET /provider/vet-links/:vetId/documents/:type — cơ sở chỉ xem được khi có liên kết `pending|active`
     * với bác sĩ đó và loại thuộc PUBLIC_TO_FACILITY. Mọi trường hợp khác là 404 giống nhau.
     */
    async facilityGet(providerUser, vetId, type) {
      if (!providerUser || providerUser.role !== 'provider' || !providerUser.providerId) throw notFound(NOT_FOUND_MSG);
      if (!isDocType(type) || !PUBLIC_TO_FACILITY.includes(type)) throw notFound(NOT_FOUND_MSG);
      const link = await models.vetFacilities.getLink(vetId, providerUser.providerId);
      if (!link || (link.status !== 'pending' && link.status !== 'active')) throw notFound(NOT_FOUND_MSG);
      const ref = await docModel.getRef(vetId, type);
      if (!ref) throw notFound(NOT_FOUND_MSG);
      const file = await readFile(ref);
      await models.audit.log({
        actorUserId: providerUser.id,
        action: 'vet_doc_viewed',
        targetType: 'user',
        targetId: vetId,
        detail: JSON.stringify({ type })
      });
      return file;
    },

    /**
     * Admin duyệt gia hạn (TRONG transaction của admin): chuyển tệp `license_renewal` sang `practice_license`
     * rồi xóa dòng `license_renewal`. Yêu cầu cũ tạo trước migration 021 không có tệp → không có gì để chuyển.
     * Gọi `removeFilesQuietly([replacedKey])` SAU commit.
     */
    async promoteRenewalTx(tx, vetId, at) {
      const renewal = await docModel.getRef(vetId, 'license_renewal', tx);
      if (!renewal) return { promoted: false, replacedKey: null };
      const prev = await docModel.upsert(tx, vetId, 'practice_license', {
        key: renewal.key,
        mime: renewal.mime,
        at: renewal.updatedAt || at
      });
      await docModel.remove(tx, vetId, 'license_renewal');
      return { promoted: true, replacedKey: prev ? prev.key : null };
    },

    /** Admin từ chối gia hạn (TRONG transaction): xóa dòng `license_renewal`; xóa tệp SAU commit. */
    async dropRenewalTx(tx, vetId) {
      const prev = await docModel.remove(tx, vetId, 'license_renewal');
      return { removedKey: prev ? prev.key : null };
    },

    /**
     * Xóa mọi dòng + tệp của bác sĩ (tệp best-effort). Dùng khi admin từ chối hồ sơ bác sĩ (phòng hờ).
     * Luồng "bác sĩ rời hệ thống" trong tương lai PHẢI gọi hàm này. KHÔNG gọi khi khóa tài khoản (khóa giữ tệp).
     */
    async purgeVetDocuments(vetId) {
      const keys = await docModel.removeAll(vetId);
      await removeFilesQuietly(keys);
      return keys.length;
    }
  };
}

module.exports = { createVetDocumentService };
