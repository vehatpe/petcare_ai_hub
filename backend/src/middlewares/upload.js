'use strict';

const multer = require('multer');
const { AppError, validation } = require('../utils/errors');

/**
 * Tạo middleware tải lên đúng một tệp ảnh vào bộ nhớ (RAM).
 * Bỏ qua mimetype/originalname; việc kiểm tra magic bytes thực hiện ở service.
 * @param {string} fieldName
 * @param {object} config
 */
function uploadSingle(fieldName, config, { label = 'Ảnh' } = {}) {
  const maxBytes = config?.storage?.uploadMaxBytes || 5242880;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      files: 1,
      fileSize: maxBytes
    }
  }).single(fieldName);

  return (req, res, next) => {
    upload(req, res, (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            const maxMb = Math.round(maxBytes / (1024 * 1024));
            return next(new AppError(413, 'file_too_large', `${label} tối đa ${maxMb} MB.`));
          }
          return next(
            validation('Tệp tải lên không hợp lệ.', {
              [fieldName]: `Chỉ được gửi đúng một ${label.toLowerCase()} hợp lệ.`
            })
          );
        }
        return next(err);
      }

      if (!req.file) {
        const missingMsg = `Chưa chọn ${label.toLowerCase()}.`;
        return next(
          validation(missingMsg, {
            [fieldName]: missingMsg
          })
        );
      }

      return next();
    });
  };
}

module.exports = { uploadSingle };
