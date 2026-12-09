/**
 * PetCare AI Hub - Hồ sơ giấy tờ của bác sĩ (tệp riêng tư).
 * Dịch vụ dùng chung cho bác sĩ / admin / cơ sở. Chỉ gọi Api.*; Api trả thẳng payload.data.
 * Exposed as window.VetDocumentService
 */
(function () {
  'use strict';
  const Api = window.Api;

  // Nhãn loại giấy tờ: MỘT nơi duy nhất.
  const DOC_LABELS = {
    practice_license: 'Chứng chỉ hành nghề (CCHN)',
    degree: 'Bằng chuyên môn',
    other: 'Giấy tờ khác',
    license_renewal: 'Tệp CCHN gia hạn'
  };
  // Nhãn rút gọn cho nút "Xem …" của admin/cơ sở.
  const SHORT_LABELS = {
    practice_license: 'CCHN',
    degree: 'bằng chuyên môn',
    other: 'giấy tờ khác',
    license_renewal: 'tệp CCHN gia hạn'
  };
  const REQUIRED_TYPES = ['practice_license', 'degree'];
  const DELETABLE_TYPES = ['other', 'license_renewal'];
  const FACILITY_TYPES = ['practice_license', 'degree', 'other'];
  // Các khóa `missing` do server trả (theo thứ tự cố định phía server).
  const MISSING_LABELS = {
    specialty: 'Chuyên khoa',
    qualifications: 'Bằng cấp & chứng chỉ đào tạo',
    experienceYears: 'Số năm kinh nghiệm',
    doc_practice_license: 'Tệp chứng chỉ hành nghề (CCHN)',
    doc_degree: 'Tệp bằng chuyên môn'
  };
  const PROFILE_FIELD_KEYS = ['specialty', 'qualifications', 'experienceYears'];

  const MAX_BYTES = 5 * 1024 * 1024;
  const ALLOWED = [
    { mime: 'application/pdf', exts: ['pdf'] },
    { mime: 'image/png', exts: ['png'] },
    { mime: 'image/jpeg', exts: ['jpg', 'jpeg'] }
  ];
  const ACCEPT = ALLOWED.map((a) => a.mime).join(',');
  const TYPE_ERROR = 'Chỉ chấp nhận tệp PDF, PNG hoặc JPG.';
  const SIZE_ERROR = 'Tệp vượt quá giới hạn 5 MB.';

  const enc = encodeURIComponent;
  const typePath = (type) => enc(String(type));

  function labelOf(type) {
    return DOC_LABELS[type] || String(type || '');
  }

  function shortLabelOf(type) {
    return SHORT_LABELS[type] || String(type || '');
  }

  function missingLabel(key) {
    return MISSING_LABELS[key] || String(key || '');
  }

  function isProfileFieldKey(key) {
    return PROFILE_FIELD_KEYS.indexOf(key) !== -1;
  }

  /** Kiểm tệp ở client (server vẫn kiểm lại nội dung thật). Trả thông điệp lỗi hoặc null. */
  function validateFile(file) {
    if (!file) return 'Vui lòng chọn một tệp.';
    const name = String(file.name || '').toLowerCase();
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot + 1) : '';
    const rule = ALLOWED.find((a) => a.mime === String(file.type || '').toLowerCase());
    if (!rule || rule.exts.indexOf(ext) === -1) return TYPE_ERROR;
    const size = Number(file.size);
    if (!Number.isFinite(size) || size <= 0) return 'Tệp rỗng hoặc không đọc được.';
    if (size > MAX_BYTES) return SIZE_ERROR;
    return null;
  }

  /** "PDF · 1,2 MB" — KHÔNG gồm tên tệp gốc. */
  function describeFile(file) {
    const mime = String(file && file.type || '').toLowerCase();
    const kind = mime === 'application/pdf' ? 'PDF' : (mime === 'image/png' ? 'PNG' : 'JPG');
    const size = Number(file && file.size) || 0;
    const mb = size >= 1024 * 1024
      ? `${(size / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
      : `${Math.max(1, Math.round(size / 1024))} KB`;
    return `${kind} · ${mb}`;
  }

  /** Thông điệp lỗi hiển thị: ưu tiên chữ của server; có dự phòng theo mã trạng thái. */
  function describeError(err, fallback) {
    const status = err && err.status;
    if (status === 413) return SIZE_ERROR;
    if (status === 429) return 'Bạn thao tác quá nhanh. Vui lòng đợi một lát rồi thử lại.';
    if (err && typeof err.message === 'string' && err.message) return err.message;
    return fallback || 'Không thực hiện được thao tác. Vui lòng thử lại.';
  }

  function hasDoc(documents, type) {
    return Array.isArray(documents) && documents.some((d) => d && d.type === type);
  }

  function docOf(documents, type) {
    return Array.isArray(documents) ? documents.find((d) => d && d.type === type) || null : null;
  }

  /** Mở tab TRƯỚC (tránh bị chặn popup), tải blob rồi để Api.openBlob mở/thu hồi URL. Lỗi: đóng tab và ném lại. */
  async function openDocument(loader) {
    const tab = typeof window.open === 'function' ? window.open('', '_blank') : null;
    try {
      const blob = await loader();
      Api.openBlob(blob, { tab, filename: 'giay-to.' + extOfBlob(blob) });
    } catch (err) {
      if (tab && !tab.closed && typeof tab.close === 'function') tab.close();
      throw err;
    }
  }

  function extOfBlob(blob) {
    const t = String(blob && blob.type || '').toLowerCase();
    if (t === 'application/pdf') return 'pdf';
    if (t === 'image/png') return 'png';
    if (t === 'image/jpeg') return 'jpg';
    return 'bin';
  }

  const VetDocumentService = {
    DOC_LABELS,
    SHORT_LABELS,
    MISSING_LABELS,
    REQUIRED_TYPES,
    DELETABLE_TYPES,
    FACILITY_TYPES,
    ACCEPT,
    MAX_BYTES,
    labelOf,
    shortLabelOf,
    missingLabel,
    isProfileFieldKey,
    validateFile,
    describeFile,
    describeError,
    hasDoc,
    docOf,
    openDocument,

    /** PUT /vet/profile/documents/:type (multipart, trường `document`). */
    upload(type, file) {
      const form = new FormData();
      form.append('document', file);
      return Api.upload(`/vet/profile/documents/${typePath(type)}`, form, { method: 'PUT' });
    },
    /** GET /vet/profile/documents/:type → Blob (tệp của chính mình). */
    view(type) {
      return Api.download(`/vet/profile/documents/${typePath(type)}`);
    },
    /** DELETE /vet/profile/documents/:type (chỉ `other`, `license_renewal`). */
    remove(type) {
      return Api.del(`/vet/profile/documents/${typePath(type)}`);
    },
    /** GET /admin/users/:id/vet-documents/:type → Blob (admin xem mọi loại). */
    adminView(vetId, type) {
      return Api.download(`/admin/users/${enc(String(vetId))}/vet-documents/${typePath(type)}`);
    },
    /** GET /provider/vet-links/:vetId/documents/:type → Blob (cơ sở: chỉ practice_license|degree|other). */
    facilityView(vetId, type) {
      return Api.download(`/provider/vet-links/${enc(String(vetId))}/documents/${typePath(type)}`);
    }
  };

  window.VetDocumentService = VetDocumentService;
})();
