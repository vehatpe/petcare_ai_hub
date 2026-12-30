'use strict';
const { assertCheckedIn, recordGate } = require('../utils/visit-guards');
const crypto = require('node:crypto');
const { notFound, validation, forbidden, conflict } = require('../utils/errors');
const { assertAllowed } = require('../utils/file-sniff');
const { todayInTz } = require('../utils/time');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeNotifier } = require('../utils/safe-notifier');

const MIMES = ['application/pdf', 'image/png', 'image/jpeg'];
const FOLDER = 'clinical';
const MAX_DRUGS = 30;
const MAX_RESULTS = 60;
const MAX_FILES = 10;
/** Bác sĩ còn được bổ sung hồ sơ bao nhiêu ngày sau ngày khám đã hoàn tất. */
const EDIT_DAYS = 7;
const NOT_FOUND_MSG = 'Không tìm thấy lịch hẹn.';
const FILE_NOT_FOUND_MSG = 'Không tìm thấy tệp.';

const daysBefore = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

/** Làm sạch một danh sách dòng nhập tay theo mô tả trường { name: [nhãn, độ dài, bắt buộc] }. */
function cleanRows(rows, spec, max, field) {
  if (!Array.isArray(rows)) throw validation('Danh sách không hợp lệ.', { [field]: 'Danh sách không hợp lệ.' });
  if (rows.length > max) throw validation(`Tối đa ${max} dòng.`, { [field]: `Tối đa ${max} dòng.` });
  return rows.map((row, i) => {
    const out = {};
    for (const [name, [label, length, required]] of Object.entries(spec)) {
      const raw = row ? row[name] : undefined;
      const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
      const key = `${field}.${i}.${name}`;
      if (required && !text) throw validation(`Dòng ${i + 1}: chưa nhập ${label}.`, { [key]: `Chưa nhập ${label}.` });
      if (text.length > length) throw validation(`Dòng ${i + 1}: ${label} tối đa ${length} ký tự.`, { [key]: `Tối đa ${length} ký tự.` });
      out[name] = text || null;
    }
    return out;
  });
}

const RX_SPEC = {
  drugName: ['tên thuốc', 150, true], dosage: ['liều dùng', 100, true],
  frequency: ['số lần dùng', 100, true], note: ['dặn dò', 300, false]
};
const LAB_SPEC = {
  testName: ['tên xét nghiệm', 150, true], indicator: ['chỉ số', 100, true], value: ['giá trị', 100, true],
  unit: ['đơn vị', 40, false], refRange: ['khoảng tham chiếu', 100, false], note: ['ghi chú', 300, false]
};

function createClinicalService({ models, config, clock = () => new Date(), storageService, notificationService, logger = console }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const clinical = models.clinical;
  const today = () => todayInTz(clock(), config.timezone);

  /** Chủ lịch hoặc bác sĩ được gắn; người khác nhận 404 như lịch không tồn tại. */
  async function access(user, bookingId) {
    let booking = null;
    if (user.role === 'customer') booking = await models.bookings.getByOwner(bookingId, user.id);
    else if (user.role === 'vet') booking = await models.bookings.getForVet(bookingId, user.id);
    if (!booking) throw notFound(NOT_FOUND_MSG);
    return booking;
  }

  async function canEdit(user, booking) {
    if (user.role !== 'vet') return false;
    const day = booking.checkoutDate || booking.date;
    if (booking.status === 'confirmed') return (await recordGate(models, config, clock, booking)) === null;
    return booking.status === 'completed' && day >= daysBefore(today(), EDIT_DAYS);
  }

  async function forEdit(user, bookingId) {
    if (user.role !== 'vet') throw forbidden('Chỉ bác sĩ phụ trách mới được cập nhật hồ sơ khám.');
    const booking = await access(user, bookingId);
    await assertCheckedIn(models, config, booking.id);
    if (!(await canEdit(user, booking))) {
      throw conflict(
        `Chỉ cập nhật được khi lịch đã xác nhận, đã tới giờ hẹn, hoặc trong ${EDIT_DAYS} ngày sau khi hoàn tất.`,
        undefined,
        'record_locked'
      );
    }
    return booking;
  }

  const audit = (user, action, bookingId, detail, tx) => models.audit.log({
    actorUserId: user.id, action, targetType: 'booking', targetId: bookingId, detail: JSON.stringify(detail)
  }, tx);

  /** Báo chủ nuôi có hồ sơ mới; mỗi lịch một thông báo mỗi ngày. Lỗi thông báo không đổi kết quả. */
  async function notifyOwner(user, bookingId) {
    await notifier.guard(async () => {
      const ctx = await models.bookings.getNotificationContext(bookingId);
      if (!ctx) return;
      await notifier.send([ctx.ownerId], {
        type: NT.BOOKING_RECORD_UPDATED,
        params: {
          audience: 'customer', bookingId: ctx.id, serviceName: ctx.serviceName,
          providerName: ctx.providerName || '', whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {})
        },
        dedupeKey: `booking:${bookingId}:record:${today()}`
      }, { actorUserId: user.id });
    });
  }

  const fileDto = ({ id, title, mime, size, createdAt }) => ({ id, title, mime, size, createdAt });

  async function view(user, booking) {
    const [prescription, labResults, files, history] = await Promise.all([
      clinical.listPrescription(booking.id), clinical.listLabResults(booking.id), clinical.listAttachments(booking.id),
      clinical.listRevisions(booking.id)
    ]);
    return { bookingId: booking.id, canEdit: await canEdit(user, booking), booking, prescription, labResults, attachments: files.map(fileDto), history };
  }

  /** Giữ lại bản cũ trước khi ghi đè (chỉ khi bản cũ có nội dung và thật sự đổi). */
  async function keepRevision(tx, user, bookingId, kind, previous, next) {
    const canon = (rows) => JSON.stringify(rows.map((r) => Object.keys(r).sort().map((k) => [k, r[k] ?? null])));
    if (!previous.length || canon(previous) === canon(next)) return;
    await clinical.addRevision(tx, { bookingId, kind, vetId: user.id, rows: previous, replacedAt: clock().toISOString() });
  }

  async function removeFileQuietly(key) {
    try { await storageService.removePrivate(key); } catch (e) { logger.warn?.('Không xóa được tệp hồ sơ khám:', e.code || e.name); }
  }

  return {
    async get(user, bookingId) {
      return view(user, await access(user, bookingId));
    },

    async savePrescription(user, bookingId, body) {
      const booking = await forEdit(user, bookingId);
      const rows = cleanRows(body?.items, RX_SPEC, MAX_DRUGS, 'items').map((row, i) => {
        const raw = body.items[i].days;
        if (raw === undefined || raw === null || raw === '') return { ...row, days: null };
        const days = Number(raw);
        if (!Number.isInteger(days) || days < 1 || days > 365) {
          throw validation(`Dòng ${i + 1}: số ngày dùng từ 1 đến 365.`, { [`items.${i}.days`]: 'Từ 1 đến 365.' });
        }
        return { ...row, days };
      });
      await models.transaction(async (tx) => {
        await keepRevision(tx, user, booking.id, 'prescription', await clinical.listPrescription(booking.id, tx), rows);
        await clinical.replacePrescription(tx, booking.id, user.id, rows);
        await audit(user, 'prescription_save', booking.id, { count: rows.length }, tx);
      });
      if (rows.length) await notifyOwner(user, booking.id);
      return view(user, booking);
    },

    async saveLabResults(user, bookingId, body) {
      const booking = await forEdit(user, bookingId);
      const rows = cleanRows(body?.results, LAB_SPEC, MAX_RESULTS, 'results');
      await models.transaction(async (tx) => {
        await keepRevision(tx, user, booking.id, 'lab', await clinical.listLabResults(booking.id, tx), rows);
        await clinical.replaceLabResults(tx, booking.id, user.id, rows);
        await audit(user, 'lab_results_save', booking.id, { count: rows.length }, tx);
      });
      if (rows.length) await notifyOwner(user, booking.id);
      return view(user, booking);
    },

    async upload(user, bookingId, file, title) {
      const booking = await forEdit(user, bookingId);
      const detected = assertAllowed(file?.buffer, MIMES);
      const name = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
      if (!name || name.length > 150) throw validation('Nhập tên tệp (tối đa 150 ký tự).', { title: 'Nhập tên tệp (tối đa 150 ký tự).' });
      if ((await clinical.listAttachments(booking.id)).length >= MAX_FILES) {
        throw conflict(`Mỗi lịch hẹn tối đa ${MAX_FILES} tệp.`, undefined, 'too_many_files');
      }
      const { key } = await storageService.putPrivate(file.buffer, { folder: FOLDER, ext: detected.ext });
      try {
        await models.transaction(async (tx) => {
          const id = crypto.randomUUID();
          await clinical.addAttachment(tx, { id, bookingId: booking.id, uploadedBy: user.id, title: name, key, mime: detected.mime, size: file.buffer.length, createdAt: clock().toISOString() });
          await audit(user, 'attachment_add', booking.id, { attachmentId: id }, tx);
        });
      } catch (err) {
        await removeFileQuietly(key);
        throw err;
      }
      await notifyOwner(user, booking.id);
      return view(user, booking);
    },

    async removeAttachment(user, bookingId, attachmentId) {
      const booking = await forEdit(user, bookingId);
      const found = await clinical.getAttachment(booking.id, attachmentId);
      if (!found) throw notFound(FILE_NOT_FOUND_MSG);
      await models.transaction(async (tx) => {
        await clinical.removeAttachment(tx, found.id);
        await audit(user, 'attachment_remove', booking.id, { attachmentId: found.id }, tx);
      });
      await removeFileQuietly(found.key);
      return view(user, booking);
    },

    async readAttachment(user, bookingId, attachmentId) {
      const booking = await access(user, bookingId);
      const found = await clinical.getAttachment(booking.id, attachmentId);
      if (!found) throw notFound(FILE_NOT_FOUND_MSG);
      const ext = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[found.mime] || 'bin';
      return { buffer: await storageService.readPrivate(found.key), mime: found.mime, ext };
    }
  };
}

module.exports = { createClinicalService };
