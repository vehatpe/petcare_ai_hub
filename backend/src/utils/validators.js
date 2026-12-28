'use strict';
const { isValidYmd, addDays, nowInTz } = require('./time');
const { SPECIES_IDS } = require('./species');
const { TIME_SLOTS } = require('./time-slots');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^(?:\+?84|0)(?:3|5|7|8|9)\d{8}$/;
const PROVIDER_TYPES = ['clinic', 'spa', 'hotel'];
const SPECIES = SPECIES_IDS;
const SEX = ['male', 'female'];
const NEUTERED = ['yes', 'no', 'unknown'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LICENSE_RE = /^[A-Za-z0-9\s/.\-]+$/;

const str = (v) => (v === undefined || v === null ? '' : String(v));
const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

function normalizePhone(raw) {
  const compact = str(raw).replace(/[\s.\-()]/g, '');
  if (!PHONE_RE.test(compact)) return null;
  return compact.replace(/^\+?84/, '0');
}

/** Thông điệp/chuẩn hóa họ tên và SĐT dùng chung cho đăng ký và cập nhật hồ sơ. */
const PHONE_ERROR = 'Số điện thoại Việt Nam gồm 10 số, ví dụ: 0912 345 678.';
const normalizeFullName = (raw) => str(raw).trim().replace(/\s+/g, ' ');
function fullNameError(name) {
  if (name.length < 2) return 'Vui lòng nhập họ và tên (ít nhất 2 ký tự).';
  if (name.length > 100) return 'Họ và tên tối đa 100 ký tự.';
  return null;
}

function parseLegalField(fieldName, val, errors) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const raw = str(val).trim();
  if (raw === '') return null;

  if (fieldName === 'licenseNo') {
    if (raw.length > 50) {
      errors.licenseNo = 'Số giấy phép hành nghề tối đa 50 ký tự.';
      return null;
    }
    if (!LICENSE_RE.test(raw)) {
      errors.licenseNo = 'Số giấy phép chỉ gồm chữ, số, khoảng trắng và các ký tự / - .';
      return null;
    }
    return raw;
  }

  if (fieldName === 'taxCode') {
    const compactTax = raw.replace(/[\s\-]/g, '');
    if (!/^\d{10}$|^\d{13}$/.test(compactTax)) {
      errors.taxCode = 'Mã số thuế phải gồm 10 hoặc 13 chữ số.';
      return null;
    }
    return compactTax;
  }

  return raw;
}

function parseLegalInfo(input, errors) {
  const licenseNo = parseLegalField('licenseNo', input.licenseNo, errors) ?? null;
  const taxCode = parseLegalField('taxCode', input.taxCode, errors) ?? null;
  return { licenseNo, taxCode };
}

function passwordOk(v) {
  const s = str(v);
  return s.length >= 8 && /[A-Za-zÀ-ỹ]/.test(s) && /\d/.test(s);
}

function maxLicenseYmd(todayYmd) {
  const year = Number(todayYmd.slice(0, 4)) + 15;
  const rest = todayYmd.slice(4);
  if (rest === '-02-29') return `${year}-02-28`;
  return `${year}${rest}`;
}

function validateRegister(input, { todayYmd = nowInTz(new Date(), 'Asia/Ho_Chi_Minh').date } = {}) {
  const role = input.role;
  const value = {
    role,
    fullName: normalizeFullName(input.fullName),
    email: str(input.email).trim().toLowerCase(),
    phone: normalizePhone(input.phone),
    password: str(input.password),
    orgName: str(input.orgName).trim(),
    orgType: str(input.orgType),
    orgArea: str(input.orgArea).trim(),
    licenseNo: null,
    taxCode: null
  };
  const errors = {};
  if (role !== 'customer' && role !== 'provider' && role !== 'vet') errors.role = 'Chỉ có thể đăng ký tài khoản chủ nuôi, đối tác hoặc bác sĩ độc lập. Tài khoản quản trị do hệ thống cấp.';
  const nameErr = fullNameError(value.fullName);
  if (nameErr) errors.fullName = nameErr;
  if (!EMAIL_RE.test(value.email) || value.email.length > 254) errors.email = 'Email chưa đúng định dạng, ví dụ: ten@gmail.com.';
  if (!value.phone) errors.phone = PHONE_ERROR;
  if (!passwordOk(value.password) || value.password.length > 72) errors.password = 'Mật khẩu cần ít nhất 8 ký tự, gồm cả chữ và số (tối đa 72 ký tự).';

  if (role === 'provider') {
    if (value.orgName.length < 2) errors.orgName = 'Vui lòng nhập tên cơ sở.';
    else if (value.orgName.length > 150) errors.orgName = 'Tên cơ sở tối đa 150 ký tự.';
    if (!PROVIDER_TYPES.includes(value.orgType)) errors.orgType = 'Vui lòng chọn loại hình cơ sở.';
    if (!value.orgArea) errors.orgArea = 'Vui lòng nhập khu vực hoạt động của cơ sở.';
    else if (value.orgArea.length > 100) errors.orgArea = 'Khu vực tối đa 100 ký tự.';

    const legal = parseLegalInfo(input, errors);
    value.licenseNo = legal.licenseNo;
    value.taxCode = legal.taxCode;
  } else if (role === 'vet') {
    // Bác sĩ độc lập: không có thông tin cơ sở/thuế (từ chối rõ ràng thay vì bỏ qua)
    value.orgName = '';
    value.orgType = '';
    if (str(input.orgName).trim()) errors.orgName = 'Bác sĩ độc lập không khai báo tên cơ sở.';
    if (str(input.orgType).trim()) errors.orgType = 'Bác sĩ độc lập không khai báo loại hình cơ sở.';
    if (input.taxCode !== undefined && input.taxCode !== null && str(input.taxCode).trim() !== '') {
      errors.taxCode = 'Mã số thuế chỉ áp dụng cho tài khoản đối tác.';
    }
    const lic = parseLegalField('licenseNo', input.licenseNo, errors);
    if (!errors.licenseNo) {
      if (!lic) errors.licenseNo = 'Vui lòng nhập số giấy phép hành nghề.';
      else value.licenseNo = lic;
    }
    if (!value.orgArea) errors.orgArea = 'Vui lòng nhập khu vực hoạt động.';
    else if (value.orgArea.length > 100) errors.orgArea = 'Khu vực tối đa 100 ký tự.';
    const exp = str(input.licenseExpiresOn).trim();
    if (!exp) {
      errors.licenseExpiresOn = 'Vui lòng nhập ngày hết hạn chứng chỉ hành nghề.';
    } else if (!isValidYmd(exp)) {
      errors.licenseExpiresOn = 'Ngày hết hạn chứng chỉ hành nghề không hợp lệ (YYYY-MM-DD).';
    } else if (exp <= todayYmd) {
      errors.licenseExpiresOn = 'Ngày hết hạn chứng chỉ hành nghề phải sau ngày hôm nay.';
    } else if (exp > maxLicenseYmd(todayYmd)) {
      errors.licenseExpiresOn = 'Ngày hết hạn chứng chỉ hành nghề không được vượt quá 15 năm kể từ hôm nay.';
    } else {
      value.licenseExpiresOn = exp;
    }
  } else {
    if (input.licenseNo !== undefined && input.licenseNo !== null && str(input.licenseNo).trim() !== '') {
      errors.licenseNo = 'Thông tin pháp lý chỉ áp dụng cho tài khoản đối tác.';
    }
    if (input.taxCode !== undefined && input.taxCode !== null && str(input.taxCode).trim() !== '') {
      errors.taxCode = 'Mã số thuế chỉ áp dụng cho tài khoản đối tác.';
    }
    if (input.licenseExpiresOn !== undefined && input.licenseExpiresOn !== null && str(input.licenseExpiresOn).trim() !== '') {
      errors.licenseExpiresOn = 'Ngày hết hạn chứng chỉ hành nghề chỉ áp dụng cho tài khoản bác sĩ.';
    }
  }
  return { errors, value };
}

const PROFILE_FIELDS = ['fullName', 'phone'];
const VET_PROFILE_FIELDS = ['fullName', 'phone', 'orgArea', 'specialty', 'qualifications', 'experienceYears', 'bio', 'licenseExpiresOn'];

/**
 * Cập nhật hồ sơ của chính mình:
 * - customer/provider/admin: chỉ `fullName` và `phone`, cập nhật từng phần.
 * - vet: thêm `orgArea`, `specialty`, `qualifications`, `experienceYears`, `bio`, `licenseExpiresOn` (xin gia hạn);
 *   `orgLicenseNo` bị khóa (422).
 */
function validateProfileUpdate(input, { role = 'customer', todayYmd = nowInTz(new Date(), 'Asia/Ho_Chi_Minh').date, currentExpiresOn = null } = {}) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const errors = {};
  const value = {};
  // defineProperty: khóa lạ như "__proto__" vẫn phải thành lỗi thật, không bị nuốt im lặng
  const setError = (key, message) => Object.defineProperty(errors, key, { value: message, enumerable: true, writable: true, configurable: true });

  const allowed = role === 'vet' ? VET_PROFILE_FIELDS : PROFILE_FIELDS;
  for (const key of Object.keys(src)) {
    if (role === 'vet' && key === 'orgLicenseNo') {
      setError('orgLicenseNo', 'Số CCHN đã khóa; liên hệ quản trị viên để chỉnh sửa.');
    } else if (!allowed.includes(key)) {
      setError(key, 'Trường này không thể thay đổi tại đây.');
    }
  }

  if (src.fullName !== undefined) {
    const name = typeof src.fullName === 'string' ? normalizeFullName(src.fullName) : '';
    const err = fullNameError(name);
    if (err) setError('fullName', err);
    else value.fullName = name;
  }
  if (src.phone !== undefined) {
    const phone = typeof src.phone === 'string' ? normalizePhone(src.phone) : null;
    if (!phone) setError('phone', PHONE_ERROR);
    else value.phone = phone;
  }

  if (role === 'vet') {
    const optStr = (key, maxLen, label) => {
      if (src[key] === undefined) return;
      if (src[key] === null) { value[key] = null; return; }
      if (typeof src[key] !== 'string') { setError(key, `${label} không hợp lệ.`); return; }
      const trimmed = src[key].trim();
      if (!trimmed) { value[key] = null; return; }
      if (trimmed.length > maxLen) { setError(key, `${label} tối đa ${maxLen} ký tự.`); return; }
      value[key] = trimmed;
    };
    optStr('orgArea', 100, 'Khu vực');
    optStr('specialty', 120, 'Chuyên khoa');
    optStr('qualifications', 500, 'Bằng cấp / chứng chỉ');
    optStr('bio', 1000, 'Giới thiệu');

    if (src.experienceYears !== undefined) {
      if (src.experienceYears === null || src.experienceYears === '') {
        value.experienceYears = null;
      } else if (typeof src.experienceYears === 'boolean') {
        setError('experienceYears', 'Số năm kinh nghiệm phải là số nguyên từ 0 đến 60.');
      } else {
        const n = Number(src.experienceYears);
        if (!Number.isInteger(n) || n < 0 || n > 60) {
          setError('experienceYears', 'Số năm kinh nghiệm phải là số nguyên từ 0 đến 60.');
        } else {
          value.experienceYears = n;
        }
      }
    }

    if (src.licenseExpiresOn !== undefined) {
      const exp = typeof src.licenseExpiresOn === 'string' ? src.licenseExpiresOn.trim() : '';
      if (!exp || !isValidYmd(exp)) {
        setError('licenseExpiresOn', 'Ngày hết hạn chứng chỉ hành nghề không hợp lệ (YYYY-MM-DD).');
      } else if (exp <= todayYmd) {
        setError('licenseExpiresOn', 'Ngày hết hạn mới phải sau ngày hôm nay.');
      } else if (currentExpiresOn && exp <= currentExpiresOn) {
        setError('licenseExpiresOn', 'Ngày hết hạn mới phải sau ngày hết hạn hiện tại.');
      } else if (exp > maxLicenseYmd(todayYmd)) {
        setError('licenseExpiresOn', 'Ngày hết hạn mới không được vượt quá 15 năm kể từ hôm nay.');
      } else {
        value.pendingLicenseExpiresOn = exp;
      }
    }
  }

  if (Object.keys(errors).length === 0 && Object.keys(value).length === 0) {
    setError('body', 'Không có thông tin nào để cập nhật.');
  }
  return { errors, value };
}

function validateVetInput(input) {
  const value = {
    fullName: str(input.fullName).trim().replace(/\s+/g, ' '),
    email: str(input.email).trim().toLowerCase(),
    phone: normalizePhone(input.phone)
  };
  const errors = {};
  if (value.fullName.length < 2) errors.fullName = 'Vui lòng nhập họ và tên bác sĩ (ít nhất 2 ký tự).';
  else if (value.fullName.length > 100) errors.fullName = 'Họ và tên bác sĩ tối đa 100 ký tự.';
  if (!EMAIL_RE.test(value.email) || value.email.length > 254) errors.email = 'Email chưa đúng định dạng, ví dụ: bacsi@clinic.vn.';
  if (!value.phone) errors.phone = 'Số điện thoại Việt Nam gồm 10 số, ví dụ: 0912 345 678.';
  return { errors, value };
}

function validateChangePassword(input) {
  const currentPassword = str(input.currentPassword);
  const newPassword = str(input.newPassword);
  const errors = {};
  if (!currentPassword) errors.currentPassword = 'Vui lòng nhập mật khẩu hiện tại.';
  if (!newPassword) errors.newPassword = 'Vui lòng nhập mật khẩu mới.';
  else if (!passwordOk(newPassword) || newPassword.length > 72) {
    errors.newPassword = 'Mật khẩu mới cần ít nhất 8 ký tự, gồm cả chữ và số (tối đa 72 ký tự).';
  } else if (currentPassword === newPassword) {
    errors.newPassword = 'Mật khẩu mới phải khác mật khẩu hiện tại.';
  }
  return { errors, value: { currentPassword, newPassword } };
}

/** R2A: đầu vào đặt lại mật khẩu. `errors.token` = token thiếu/quá dài (service đổi thành 400 chung, không lộ chi tiết). */
function validateResetPassword(input) {
  const token = str(input.token).trim();
  const newPassword = str(input.newPassword);
  const errors = {};
  if (!token || token.length > 200) errors.token = 'invalid';
  if (!newPassword) errors.newPassword = 'Vui lòng nhập mật khẩu mới.';
  else if (!passwordOk(newPassword) || newPassword.length > 72) {
    errors.newPassword = 'Mật khẩu mới cần ít nhất 8 ký tự, gồm cả chữ và số (tối đa 72 ký tự).';
  }
  return { errors, value: { token, newPassword } };
}

function parseWeight(raw, errors, key = 'weightKg') {
  if (raw === undefined || raw === null || raw === '') return null;
  const w = typeof raw === 'number' ? raw : Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(w) || w < 0.005 || w > 150) {
    errors[key] = 'Cân nặng cần trong khoảng 0,005 – 150 kg.';
    return null;
  }
  return Math.round(w * 1000) / 1000;
}

/** hasPhoto tells whether the key was present (PUT keeps the stored photo when absent). */
function validatePet(input, today) {
  const errors = {};
  const name = str(input.name).trim();
  if (!name) errors.name = 'Vui lòng nhập tên của bé.';
  else if (name.length > 40) errors.name = 'Tên tối đa 40 ký tự.';
  if (!SPECIES.includes(input.species)) errors.species = 'Vui lòng chọn loài.';
  if (!SEX.includes(input.sex)) errors.sex = 'Vui lòng chọn giới tính.';

  const birthDate = str(input.birthDate);
  if (!birthDate) errors.birthDate = 'Vui lòng chọn ngày sinh. Nếu không nhớ chính xác, hãy chọn ngày gần đúng.';
  else if (!isValidYmd(birthDate)) errors.birthDate = 'Ngày sinh chưa hợp lệ.';
  else if (birthDate > today) errors.birthDate = 'Ngày sinh không thể ở tương lai.';
  else if (birthDate < '1995-01-01') errors.birthDate = 'Ngày sinh quá xa, vui lòng kiểm tra lại.';

  const weightKg = parseWeight(input.weightKg, errors);
  const microchip = str(input.microchip).trim();
  if (microchip && !/^\d{15}$/.test(microchip)) errors.microchip = 'Mã microchip gồm đúng 15 chữ số.';
  const conditions = str(input.conditions).trim();
  if (conditions.length > 500) errors.conditions = 'Ghi chú sức khỏe tối đa 500 ký tự.';
  const breed = str(input.breed).trim();
  if (breed.length > 80) errors.breed = 'Giống tối đa 80 ký tự.';
  const color = str(input.color).trim();
  if (color.length > 50) errors.color = 'Màu lông tối đa 50 ký tự.';

  if (input.photo !== undefined) {
    errors.photo = 'Hãy tải ảnh bằng chức năng tải tệp.';
  }
  return {
    errors,
    hasPhoto: false,
    value: {
      name, species: input.species, breed, sex: input.sex, birthDate, weightKg, color,
      neutered: NEUTERED.includes(input.neutered) ? input.neutered : 'unknown', microchip, conditions
    }
  };
}

function parseTemperature(raw, errors) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 30 || n > 45) {
    errors.temperatureC = 'Nhiệt độ hợp lệ từ 30 đến 45 °C.';
    return null;
  }
  return Math.round(n * 100) / 100;
}

function validateVitals(input, today) {
  const errors = {};
  const hasWeight = input.weightKg !== undefined && input.weightKg !== null && input.weightKg !== '';
  const hasTemp = input.temperatureC !== undefined && input.temperatureC !== null && input.temperatureC !== '';
  if (!hasWeight && !hasTemp) {
    errors.weightKg = 'Vui lòng nhập ít nhất cân nặng hoặc nhiệt độ.';
  }
  const weightKg = hasWeight ? parseWeight(input.weightKg, errors) : null;
  const temperatureC = hasTemp ? parseTemperature(input.temperatureC, errors) : null;
  let measuredOn = today;
  if (input.measuredOn !== undefined && input.measuredOn !== null && input.measuredOn !== '') {
    measuredOn = str(input.measuredOn);
    if (!isValidYmd(measuredOn)) errors.measuredOn = 'Ngày đo chưa hợp lệ.';
    else if (measuredOn > today) errors.measuredOn = 'Ngày đo không thể ở tương lai.';
  }
  return { errors, value: { weightKg, temperatureC, measuredOn } };
}

function validateWeight(input, today) {
  const errors = {};
  if (input.weightKg === undefined || input.weightKg === null || input.weightKg === '') errors.weightKg = 'Vui lòng nhập cân nặng.';
  const weightKg = parseWeight(input.weightKg, errors);
  let measuredOn = today;
  if (input.measuredOn !== undefined && input.measuredOn !== null && input.measuredOn !== '') {
    measuredOn = str(input.measuredOn);
    if (!isValidYmd(measuredOn)) errors.measuredOn = 'Ngày đo chưa hợp lệ.';
    else if (measuredOn > today) errors.measuredOn = 'Ngày đo không thể ở tương lai.';
  }
  return { errors, value: { weightKg, measuredOn } };
}

function validateVaccination(input, today) {
  const errors = {};
  const vaccineName = str(input.vaccineName).trim();
  if (!vaccineName) errors.vaccineName = 'Vui lòng nhập tên vắc-xin.';
  else if (vaccineName.length > 80) errors.vaccineName = 'Tên vắc-xin tối đa 80 ký tự.';
  const administeredOn = str(input.administeredOn);
  if (!isValidYmd(administeredOn)) errors.administeredOn = 'Vui lòng chọn ngày tiêm hợp lệ.';
  else if (administeredOn > today) errors.administeredOn = 'Ngày tiêm không thể ở tương lai.';
  let nextDueOn = null;
  if (input.nextDueOn !== undefined && input.nextDueOn !== null && input.nextDueOn !== '') {
    nextDueOn = str(input.nextDueOn);
    if (!isValidYmd(nextDueOn)) errors.nextDueOn = 'Ngày tiêm nhắc lại chưa hợp lệ.';
    else if (!errors.administeredOn && nextDueOn < administeredOn) errors.nextDueOn = 'Ngày nhắc lại không thể trước ngày tiêm.';
  }
  const providerName = str(input.providerName).trim();
  if (providerName.length > 120) errors.providerName = 'Tên cơ sở tối đa 120 ký tự.';
  const batchNo = str(input.batchNo).trim();
  if (batchNo.length > 40) errors.batchNo = 'Số lô tối đa 40 ký tự.';
  return { errors, value: { vaccineName, administeredOn, nextDueOn, providerName, batchNo } };
}

function validateMedicalRecord(input, today) {
  const errors = {};
  const visitDate = str(input.visitDate);
  if (!isValidYmd(visitDate)) errors.visitDate = 'Vui lòng chọn ngày khám hợp lệ.';
  else if (visitDate > today) errors.visitDate = 'Ngày khám không thể ở tương lai.';
  const labels = { subjective: 'Triệu chứng chủ nuôi mô tả (S)', objective: 'Khám lâm sàng (O)', assessment: 'Đánh giá (A)', plan: 'Kế hoạch (P)' };
  const value = { visitDate };
  for (const k of Object.keys(labels)) {
    value[k] = str(input[k]).trim();
    if (!value[k]) errors[k] = `Vui lòng nhập: ${labels[k]}.`;
    else if (value[k].length > 2000) errors[k] = 'Tối đa 2000 ký tự.';
  }
  if (input.bookingId !== undefined && input.bookingId !== null && input.bookingId !== '') {
    if (!isUuid(input.bookingId)) errors.bookingId = 'Mã lịch hẹn không hợp lệ.';
    else value.bookingId = input.bookingId.toLowerCase();
  }
  // Ngày tái khám (tùy chọn): kiểm ĐỊNH DẠNG ở đây; khoảng hợp lệ so với ngày khám của lịch do checkNextVisitRange.
  value.nextVisitDate = null;
  if (input.nextVisitDate !== undefined && input.nextVisitDate !== null && input.nextVisitDate !== '') {
    if (typeof input.nextVisitDate !== 'string' || !isValidYmd(input.nextVisitDate)) {
      errors.nextVisitDate = NEXT_VISIT_FORMAT_ERROR;
    } else {
      value.nextVisitDate = input.nextVisitDate;
    }
  }
  return { errors, value };
}

const NEXT_VISIT_MAX_DAYS = 366;
const NEXT_VISIT_FORMAT_ERROR = 'Ngày tái khám không hợp lệ (YYYY-MM-DD).';
const NEXT_VISIT_RANGE_ERROR = 'Ngày tái khám phải từ ngày khám và tối đa 366 ngày sau ngày khám.';

/** Trả chuỗi lỗi nếu `nextVisitDate` (YYYY-MM-DD hợp lệ) nằm ngoài [visitDate, visitDate + 366 ngày]; ngược lại null. */
function checkNextVisitRange(nextVisitDate, visitDate) {
  if (!nextVisitDate) return null;
  if (nextVisitDate < visitDate || nextVisitDate > addDays(visitDate, NEXT_VISIT_MAX_DAYS)) return NEXT_VISIT_RANGE_ERROR;
  return null;
}

const HEALTH_CATEGORIES = ['grooming', 'hotel'];
const HEALTH_DECL_ERROR = 'Vui lòng xác nhận tình trạng sức khỏe của thú cưng trước khi đặt lịch này.';
const HEALTH_NOTES_MAX = 500;

/**
 * Khai báo sức khỏe khi đặt lịch. grooming/hotel: `healthDeclaration` bắt buộc đúng `true`; `healthNotes` tùy chọn (≤ 500).
 * medical: bỏ qua cả hai trường (không báo lỗi dù có gửi). Không lọc nội dung ghi chú (giao diện tự escape).
 */
function validateHealthDeclaration(input, category) {
  const empty = { healthDeclaration: false, healthNotes: null };
  if (!HEALTH_CATEGORIES.includes(category)) return { errors: {}, value: empty };
  const errors = {};
  if (!input || input.healthDeclaration !== true) errors.healthDeclaration = HEALTH_DECL_ERROR;
  let healthNotes = null;
  const raw = input ? input.healthNotes : undefined;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'string') errors.healthNotes = 'Ghi chú sức khỏe không hợp lệ.';
    else {
      const trimmed = raw.trim();
      if (trimmed.length > HEALTH_NOTES_MAX) errors.healthNotes = `Ghi chú sức khỏe tối đa ${HEALTH_NOTES_MAX} ký tự.`;
      else if (trimmed) healthNotes = trimmed;
    }
  }
  if (Object.keys(errors).length) return { errors, value: empty };
  return { errors, value: { healthDeclaration: true, healthNotes } };
}

function validateBooking(input, now, maxAdvanceDays = 90) {
  const errors = {};
  const petId = str(input.petId);
  if (!isUuid(petId)) errors.petId = 'Vui lòng chọn thú cưng.';
  const serviceId = str(input.serviceId).trim();
  if (!serviceId) errors.serviceId = 'Vui lòng chọn dịch vụ.';
  const date = str(input.date);
  if (!isValidYmd(date)) errors.date = 'Vui lòng chọn ngày hẹn hợp lệ.';
  else if (date < now.date) errors.date = 'Không thể đặt lịch cho ngày đã qua.';
  else if (date > addDays(now.date, maxAdvanceDays)) errors.date = `Chỉ được đặt lịch trước tối đa ${maxAdvanceDays} ngày.`;
  const time = str(input.time);
  if (!TIME_SLOTS.includes(time)) errors.time = 'Vui lòng chọn một khung giờ có sẵn.';
  else if (!errors.date && date === now.date && time <= now.time) errors.time = 'Khung giờ này đã qua. Vui lòng chọn giờ khác.';
  const notes = str(input.notes).trim();
  if (notes.length > 500) errors.notes = 'Ghi chú tối đa 500 ký tự.';
  return { errors, value: { petId: petId.toLowerCase(), serviceId, date, time, notes } };
}

const SERVICE_CATEGORIES = [
  { id: 'medical', labels: ['Khám & điều trị', 'Tiêm chủng', 'Phòng bệnh', 'Phẫu thuật'] },
  { id: 'grooming', labels: ['Spa & làm đẹp', 'Cắt tỉa lông', 'Tắm & vệ sinh'] },
  { id: 'hotel', labels: ['Lưu trú', 'Trông giữ theo giờ'] }
];

const SERVICE_LIMITS = {
  priceMaxVnd: 100000000,
  capacityMax: 50,
  nameMax: 200,
  unitMax: 30,
  descriptionMax: 500,
  maxServicesPerProvider: 50,
  durationMin: 5,
  durationMax: 90,
  durationStep: 5,
  durationDefault: 30
};

function getServiceOptions() {
  return {
    categories: SERVICE_CATEGORIES.map((c) => ({ id: c.id, labels: [...c.labels] })),
    priceMaxVnd: SERVICE_LIMITS.priceMaxVnd,
    capacityMax: SERVICE_LIMITS.capacityMax,
    nameMax: SERVICE_LIMITS.nameMax,
    unitMax: SERVICE_LIMITS.unitMax
  };
}

function validateServiceInput(input = {}, isUpdate = false) {
  const errors = {};
  const value = {};

  // name: 3-200 chars (trim)
  if (input.name !== undefined || !isUpdate) {
    const rawName = str(input.name).trim();
    if (!rawName) {
      errors.name = 'Vui lòng nhập tên dịch vụ.';
    } else if (rawName.length < 3) {
      errors.name = 'Tên dịch vụ tối thiểu 3 ký tự.';
    } else if (rawName.length > SERVICE_LIMITS.nameMax) {
      errors.name = `Tên dịch vụ tối đa ${SERVICE_LIMITS.nameMax} ký tự.`;
    } else {
      value.name = rawName;
    }
  }

  // description: <= 500 chars (optional, default '')
  if (input.description !== undefined) {
    const rawDesc = str(input.description).trim();
    if (rawDesc.length > SERVICE_LIMITS.descriptionMax) {
      errors.description = `Mô tả dịch vụ tối đa ${SERVICE_LIMITS.descriptionMax} ký tự.`;
    } else {
      value.description = rawDesc;
    }
  } else if (!isUpdate) {
    value.description = '';
  }

  // category: medical | grooming | hotel
  let catDef = null;
  if (input.category !== undefined || !isUpdate) {
    const rawCat = str(input.category).trim();
    catDef = SERVICE_CATEGORIES.find((c) => c.id === rawCat);
    if (!catDef) {
      errors.category = 'Danh mục không hợp lệ (chỉ chấp nhận: medical, grooming, hotel).';
    } else {
      value.category = rawCat;
    }
  }

  // categoryLabel: thuộc danh mục tương ứng, nếu thiếu thì mặc định nhãn đầu của danh mục
  if (input.categoryLabel !== undefined) {
    const rawLabel = str(input.categoryLabel).trim();
    if (catDef) {
      if (!catDef.labels.includes(rawLabel)) {
        errors.categoryLabel = `Nhãn danh mục không hợp lệ cho ${catDef.id}. Các nhãn hợp lệ: ${catDef.labels.join(', ')}.`;
      } else {
        value.categoryLabel = rawLabel;
      }
    } else if (!isUpdate || input.category !== undefined) {
      // nếu category lỗi, không thể gán nhãn
    } else {
      // isUpdate nhưng không đổi category, cần validate đối chiếu sau hoặc kiểm tra nhãn thuộc bất kỳ category nào
      value.categoryLabel = rawLabel;
    }
  } else if (!isUpdate && catDef) {
    value.categoryLabel = catDef.labels[0];
  }

  // priceVnd: integer 0 - 100,000,000
  if (input.priceVnd !== undefined || !isUpdate) {
    const rawPrice = Number(input.priceVnd);
    if (!Number.isInteger(rawPrice) || rawPrice < 0 || rawPrice > SERVICE_LIMITS.priceMaxVnd) {
      errors.priceVnd = `Giá dịch vụ phải là số nguyên từ 0 đến ${SERVICE_LIMITS.priceMaxVnd.toLocaleString('vi-VN')} đ.`;
    } else {
      value.priceVnd = rawPrice;
    }
  }

  // unit: 1-30 chars
  if (input.unit !== undefined || !isUpdate) {
    const rawUnit = str(input.unit).trim();
    if (!rawUnit) {
      errors.unit = 'Vui lòng nhập đơn vị tính (ví dụ: lượt khám, ngày, liệu trình).';
    } else if (rawUnit.length > SERVICE_LIMITS.unitMax) {
      errors.unit = `Đơn vị tính tối đa ${SERVICE_LIMITS.unitMax} ký tự.`;
    } else {
      value.unit = rawUnit;
    }
  }

  // slotCapacity: integer 1 - 50 (default 3 if creating and not provided)
  if (input.slotCapacity !== undefined) {
    const rawCap = Number(input.slotCapacity);
    if (!Number.isInteger(rawCap) || rawCap < 1 || rawCap > SERVICE_LIMITS.capacityMax) {
      errors.slotCapacity = `Sức chứa mỗi khung giờ phải là số nguyên từ 1 đến ${SERVICE_LIMITS.capacityMax}.`;
    } else {
      value.slotCapacity = rawCap;
    }
  } else if (!isUpdate) {
    value.slotCapacity = 3;
  }

  // depositPercent: % đặt cọc, số nguyên 0-100 (thiếu khi tạo → 0).
  if (input.depositPercent !== undefined) {
    const pct = Number(input.depositPercent);
    if (!Number.isInteger(pct) || pct < 0 || pct > 100 || input.depositPercent === null || input.depositPercent === '') {
      errors.depositPercent = 'Tỷ lệ đặt cọc phải là số nguyên từ 0 đến 100.';
    } else value.depositPercent = pct;
  }

  // durationMinutes (SLOT-A): số nguyên 5-90, bội của 5; thiếu khi tạo → 30. Hotel không dùng nhưng vẫn lưu.
  if (input.durationMinutes !== undefined) {
    const rawDur = typeof input.durationMinutes === 'string' ? Number(input.durationMinutes.trim() === '' ? NaN : input.durationMinutes) : Number(input.durationMinutes);
    if (
      typeof input.durationMinutes === 'boolean' || input.durationMinutes === null ||
      !Number.isInteger(rawDur) || rawDur < SERVICE_LIMITS.durationMin || rawDur > SERVICE_LIMITS.durationMax || rawDur % SERVICE_LIMITS.durationStep !== 0
    ) {
      errors.durationMinutes = `Thời lượng dịch vụ phải là số phút nguyên từ ${SERVICE_LIMITS.durationMin} đến ${SERVICE_LIMITS.durationMax}, là bội của ${SERVICE_LIMITS.durationStep}.`;
    } else {
      value.durationMinutes = rawDur;
    }
  } else if (!isUpdate) {
    value.durationMinutes = SERVICE_LIMITS.durationDefault;
  }

  return { errors, value };
}

module.exports = {
  EMAIL_RE, TIME_SLOTS, PROVIDER_TYPES, isUuid, normalizePhone, parseLegalInfo, parseLegalField, validateRegister, validateProfileUpdate, validateVetInput, validateChangePassword, validateResetPassword, validatePet,
  validateWeight, validateVitals, validateVaccination, validateMedicalRecord, validateBooking, validateHealthDeclaration, checkNextVisitRange,
  HEALTH_CATEGORIES, NEXT_VISIT_MAX_DAYS,
  SERVICE_CATEGORIES, SERVICE_LIMITS, getServiceOptions, validateServiceInput
};
