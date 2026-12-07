'use strict';

/**
 * Hồ sơ giấy tờ chính thức của bác sĩ (bảng dbo.Vet_Documents) — hằng và luật thuần.
 * Không có loại giấy tờ tùy thân (CCCD): hệ thống không lưu và không có đường tải loại đó.
 */

/** Mọi loại tệp được lưu: một tệp cho mỗi (bác sĩ, loại). */
const DOC_TYPES = Object.freeze(['practice_license', 'degree', 'other', 'license_renewal']);

/** Bắt buộc để được gửi yêu cầu liên kết cơ sở. */
const REQUIRED_DOC_TYPES = Object.freeze(['practice_license', 'degree']);

/** Cơ sở (có liên kết pending|active) chỉ được xem các loại này; KHÔNG được xem `license_renewal`. */
const PUBLIC_TO_FACILITY = Object.freeze(['practice_license', 'degree', 'other']);

/** Loại chỉ được xóa trực tiếp (loại bắt buộc chỉ được thay thế). */
const DELETABLE_DOC_TYPES = Object.freeze(['other', 'license_renewal']);

/** Thứ tự cố định của các khóa còn thiếu trong `missingForLinkRequest`. */
const MISSING_KEYS = Object.freeze(['specialty', 'qualifications', 'experienceYears', 'doc_practice_license', 'doc_degree']);

const MISSING_MESSAGES = Object.freeze({
  specialty: 'Vui lòng nhập chuyên khoa.',
  qualifications: 'Vui lòng nhập bằng cấp / chứng chỉ.',
  experienceYears: 'Vui lòng nhập số năm kinh nghiệm (0 nếu mới ra trường).',
  doc_practice_license: 'Vui lòng tải lên tệp chứng chỉ hành nghề (CCHN).',
  doc_degree: 'Vui lòng tải lên tệp bằng chuyên môn.'
});

const isDocType = (t) => typeof t === 'string' && DOC_TYPES.includes(t);

const hasText = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * Các khóa hồ sơ còn thiếu để được gửi yêu cầu liên kết, theo thứ tự `MISSING_KEYS`.
 * - `bio` KHÔNG bắt buộc.
 * - `experienceYears` thiếu khi null/undefined; 0 là hợp lệ.
 * @param {{specialty?: string|null, qualifications?: string|null, experienceYears?: number|null}} userRow
 * @param {string[]} docTypes các loại tệp bác sĩ đã có
 * @returns {string[]}
 */
function missingForLinkRequest(userRow, docTypes) {
  const u = userRow || {};
  const have = new Set(Array.isArray(docTypes) ? docTypes : []);
  const missing = [];
  if (!hasText(u.specialty)) missing.push('specialty');
  if (!hasText(u.qualifications)) missing.push('qualifications');
  if (u.experienceYears === null || u.experienceYears === undefined || Number.isNaN(Number(u.experienceYears))) {
    missing.push('experienceYears');
  }
  if (!have.has('practice_license')) missing.push('doc_practice_license');
  if (!have.has('degree')) missing.push('doc_degree');
  return missing;
}

/** Bản đồ lỗi theo trường (tiếng Việt) cho danh sách khóa còn thiếu. */
function missingErrors(missing) {
  const out = {};
  for (const k of missing) out[k] = MISSING_MESSAGES[k];
  return out;
}

module.exports = {
  DOC_TYPES,
  REQUIRED_DOC_TYPES,
  PUBLIC_TO_FACILITY,
  DELETABLE_DOC_TYPES,
  MISSING_KEYS,
  MISSING_MESSAGES,
  isDocType,
  missingForLinkRequest,
  missingErrors
};
