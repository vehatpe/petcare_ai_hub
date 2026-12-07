'use strict';

const crypto = require('node:crypto');
const { AppError } = require('../../src/utils/errors');

/**
 * Bản giả lưu trữ ảnh trong bộ nhớ dùng cho unit/integration test.
 */
function createFakeStorageService() {
  const files = new Map();
  const privateFiles = new Map();

  return {
    files,
    async upload(buffer, { folder, ext }) {
      const publicId = `${folder}/${crypto.randomUUID()}.${ext}`;
      files.set(publicId, Buffer.from(buffer));
      return {
        url: `/uploads/${publicId}`,
        publicId
      };
    },
    async remove(publicId) {
      if (!publicId) return;
      files.delete(publicId);
    },

    // Tệp riêng tư (giấy phép cơ sở, hồ sơ bác sĩ): cùng hợp đồng với storage.service thật.
    privateFiles,
    async putPrivate(buffer, { folder, ext }) {
      const key = `${folder}/${crypto.randomUUID()}.${ext}`;
      privateFiles.set(key, Buffer.from(buffer));
      return { key };
    },
    async readPrivate(key) {
      if (!privateFiles.has(key)) throw new AppError(404, 'not_found', 'Không tìm thấy tệp giấy phép.');
      return Buffer.from(privateFiles.get(key));
    },
    async removePrivate(key) {
      if (!key) return;
      privateFiles.delete(key);
    }
  };
}

module.exports = { createFakeStorageService };
