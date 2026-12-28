'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { AppError, validation } = require('../utils/errors');

const ALLOWED_FOLDERS = new Set(['pets', 'avatars']);
const ALLOWED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const ALLOWED_PRIVATE_FOLDERS = new Set(['licenses', 'vet-docs', 'clinical']);
const ALLOWED_PRIVATE_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg']);
const SAFE_PUBLIC_ID = /^[a-z0-9/_.-]+$/i;

function assertValidFolder(folder) {
  if (!ALLOWED_FOLDERS.has(folder)) {
    throw validation('Thư mục lưu trữ không hợp lệ.');
  }
}

function assertValidExt(ext) {
  const clean = String(ext || '').toLowerCase();
  if (!ALLOWED_EXTS.has(clean)) {
    throw validation('Định dạng ảnh không hợp lệ.');
  }
  return clean;
}

function assertValidPrivateFolder(folder) {
  if (!ALLOWED_PRIVATE_FOLDERS.has(folder)) {
    throw validation('Thư mục lưu trữ riêng tư không hợp lệ.');
  }
}

function assertValidPrivateExt(ext) {
  const clean = String(ext || '').toLowerCase();
  if (!ALLOWED_PRIVATE_EXTS.has(clean)) {
    throw validation('Định dạng tệp riêng tư không hợp lệ.');
  }
  return clean;
}

function assertValidKey(key) {
  if (!key || typeof key !== 'string' || !SAFE_PUBLIC_ID.test(key) || key.includes('..') || key.startsWith('/')) {
    throw validation('Mã tệp lưu trữ không hợp lệ.');
  }
}

function resolveLocalPath(uploadDir, publicId) {
  if (!publicId || typeof publicId !== 'string' || !SAFE_PUBLIC_ID.test(publicId) || publicId.includes('..') || publicId.startsWith('/')) {
    throw validation('Mã tệp lưu trữ không hợp lệ.');
  }
  const baseDir = path.resolve(uploadDir);
  const target = path.resolve(baseDir, publicId);
  if (!target.startsWith(baseDir + path.sep)) {
    throw validation('Đường dẫn tệp lưu trữ không hợp lệ.');
  }
  return target;
}

/**
 * Tạo service lưu trữ ảnh theo driver 'local' hoặc 'cloudinary'.
 * @param {{ config: object, cloudinaryClient?: object }} deps
 */
function createStorageService({ config, cloudinaryClient } = {}) {
  const storageCfg = config?.storage || {};
  const driver = storageCfg.driver || 'local';

  if (driver === 'cloudinary') {
    const getClient = () => {
      if (cloudinaryClient) return cloudinaryClient;
      const cld = require('cloudinary').v2;
      cld.config({
        cloud_name: storageCfg.cloudinary?.cloudName,
        api_key: storageCfg.cloudinary?.apiKey,
        api_secret: storageCfg.cloudinary?.apiSecret,
        secure: true
      });
      return cld;
    };

    return {
      async upload(buffer, { folder, ext }) {
        assertValidFolder(folder);
        assertValidExt(ext);
        const cld = getClient();
        const publicId = `${folder}/${crypto.randomUUID()}`;
        try {
          const result = await new Promise((resolve, reject) => {
            const stream = cld.uploader.upload_stream(
              { public_id: publicId, resource_type: 'image', type: 'upload', overwrite: false },
              (err, res) => (err ? reject(err) : resolve(res))
            );
            stream.end(buffer);
          });
          return {
            url: result.secure_url,
            publicId: result.public_id || publicId
          };
        } catch {
          throw new AppError(502, 'storage_error', 'Không lưu được ảnh, thử lại sau.');
        }
      },

      async remove(publicId) {
        if (!publicId) return;
        const cld = getClient();
        try {
          await cld.uploader.destroy(publicId, { resource_type: 'image', type: 'upload', invalidate: true });
        } catch {
          throw new AppError(502, 'storage_error', 'Không lưu được ảnh, thử lại sau.');
        }
      },

      async putPrivate(buffer, { folder, ext }) {
        assertValidPrivateFolder(folder);
        const cleanExt = assertValidPrivateExt(ext);
        const cld = getClient();
        const key = `${folder}/${crypto.randomUUID()}.${cleanExt}`;
        try {
          const result = await new Promise((resolve, reject) => {
            const stream = cld.uploader.upload_stream(
              { public_id: key, resource_type: 'raw', type: 'authenticated', overwrite: false },
              (err, res) => (err ? reject(err) : resolve(res))
            );
            stream.end(buffer);
          });
          return { key: result?.public_id || key };
        } catch {
          throw new AppError(502, 'storage_error', 'Không lưu được tệp giấy phép, thử lại sau.');
        }
      },

      async readPrivate(key) {
        assertValidKey(key);
        const cld = getClient();
        let signedUrl;
        try {
          if (typeof cld.utils?.private_download_url === 'function') {
            signedUrl = cld.utils.private_download_url(key, '', { resource_type: 'raw', type: 'authenticated' });
          } else {
            signedUrl = cld.utils.url(key, { resource_type: 'raw', type: 'authenticated', sign_url: true, secure: true });
          }
        } catch {
          throw new AppError(502, 'storage_error', 'Không đọc được tệp giấy phép, thử lại sau.');
        }

        let res;
        try {
          res = await fetch(signedUrl);
        } catch {
          throw new AppError(502, 'storage_error', 'Không đọc được tệp giấy phép, thử lại sau.');
        }
        if (res.status === 404) {
          throw new AppError(404, 'not_found', 'Không tìm thấy tệp giấy phép.');
        }
        if (!res.ok) {
          throw new AppError(502, 'storage_error', 'Không đọc được tệp giấy phép, thử lại sau.');
        }
        return Buffer.from(await res.arrayBuffer());
      },

      async removePrivate(key) {
        if (!key) return;
        assertValidKey(key);
        const cld = getClient();
        try {
          await cld.uploader.destroy(key, { resource_type: 'raw', type: 'authenticated' });
        } catch {
          throw new AppError(502, 'storage_error', 'Không xóa được tệp giấy phép, thử lại sau.');
        }
      }
    };
  }

  // Driver 'local'
  const uploadDir = storageCfg.uploadDir || path.resolve(__dirname, '../../uploads');
  const privateDir = storageCfg.privateDir || path.resolve(__dirname, '../../private-uploads');
  const publicBaseUrl = String(storageCfg.publicBaseUrl || '').replace(/\/+$/, '');

  return {
    async upload(buffer, { folder, ext }) {
      assertValidFolder(folder);
      const cleanExt = assertValidExt(ext);
      const id = crypto.randomUUID();
      const publicId = `${folder}/${id}.${cleanExt}`;
      const target = resolveLocalPath(uploadDir, publicId);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, buffer);
      return {
        url: `${publicBaseUrl}/uploads/${publicId}`,
        publicId
      };
    },

    async remove(publicId) {
      if (!publicId) return;
      const target = resolveLocalPath(uploadDir, publicId);
      try {
        await fs.promises.unlink(target);
      } catch (err) {
        if (err && err.code === 'ENOENT') return;
        throw err;
      }
    },

    async putPrivate(buffer, { folder, ext }) {
      assertValidPrivateFolder(folder);
      const cleanExt = assertValidPrivateExt(ext);
      const key = `${folder}/${crypto.randomUUID()}.${cleanExt}`;
      const target = resolveLocalPath(privateDir, key);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, buffer);
      return { key };
    },

    async readPrivate(key) {
      const target = resolveLocalPath(privateDir, key);
      try {
        return await fs.promises.readFile(target);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          throw new AppError(404, 'not_found', 'Không tìm thấy tệp giấy phép.');
        }
        throw err;
      }
    },

    async removePrivate(key) {
      if (!key) return;
      const target = resolveLocalPath(privateDir, key);
      try {
        await fs.promises.unlink(target);
      } catch (err) {
        if (err && err.code === 'ENOENT') return;
        throw err;
      }
    }
  };
}

module.exports = { createStorageService };
