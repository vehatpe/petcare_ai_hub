'use strict';
const crypto = require('node:crypto');
const { T } = require('./db');

const lc = (v) => (v ? String(v).toLowerCase() : v);
const mapRx = (r) => ({ drugName: r.DrugName, dosage: r.Dosage, frequency: r.Frequency, days: r.Days ?? null, quantity: r.Quantity ?? null, unit: r.Unit || null, route: r.Route || null, note: r.Note || null });
const mapLab = (r) => ({ kind: r.Kind || 'measure', flag: r.Flag || null, testName: r.TestName, indicator: r.Indicator, value: r.Value, unit: r.Unit || null, refRange: r.RefRange || null, note: r.Note || null });
const mapAtt = (r) => r && ({
  id: lc(r.AttachmentId), bookingId: lc(r.BookingId), title: r.Title, key: r.FileKey, mime: r.Mime,
  size: r.SizeBytes, createdAt: new Date(r.CreatedAt).toISOString()
});

module.exports = (db) => ({
  async listPrescription(bookingId, runner = db) {
    return (await runner.query(
      'SELECT DrugName, Dosage, Frequency, Days, Quantity, Unit, Route, Note FROM dbo.Prescription_Items WHERE BookingId = @id ORDER BY SortOrder',
      { id: [T.guid, bookingId] }
    )).map(mapRx);
  },
  async listLabResults(bookingId, runner = db) {
    return (await runner.query(
      'SELECT TestName, Indicator, Value, Unit, RefRange, Note, Kind, Flag FROM dbo.Lab_Results WHERE BookingId = @id ORDER BY SortOrder',
      { id: [T.guid, bookingId] }
    )).map(mapLab);
  },
  async replacePrescription(tx, bookingId, vetId, items) {
    await tx.exec('DELETE FROM dbo.Prescription_Items WHERE BookingId = @id', { id: [T.guid, bookingId] });
    for (const [i, x] of items.entries()) {
      await tx.exec(
        `INSERT INTO dbo.Prescription_Items (ItemId, BookingId, VetId, SortOrder, DrugName, Dosage, Frequency, Days, Note, Quantity, Unit, Route)
         VALUES (@itemId, @id, @vetId, @sort, @drug, @dosage, @freq, @days, @note, @qty, @unit, @route)`,
        {
          itemId: [T.guid, crypto.randomUUID()], id: [T.guid, bookingId], vetId: [T.guid, vetId], sort: [T.int, i],
          drug: [T.str(150), x.drugName], dosage: [T.str(100), x.dosage], freq: [T.str(100), x.frequency],
          days: [T.int, x.days], note: [T.str(300), x.note],
          qty: [T.int, x.quantity], unit: [T.str(20), x.unit], route: [T.vstr(10), x.route]
        }
      );
    }
  },
  async replaceLabResults(tx, bookingId, vetId, results) {
    await tx.exec('DELETE FROM dbo.Lab_Results WHERE BookingId = @id', { id: [T.guid, bookingId] });
    for (const [i, x] of results.entries()) {
      await tx.exec(
        `INSERT INTO dbo.Lab_Results (ResultId, BookingId, VetId, SortOrder, TestName, Indicator, Value, Unit, RefRange, Note, Kind, Flag)
         VALUES (@resultId, @id, @vetId, @sort, @test, @indicator, @value, @unit, @ref, @note, @kind, @flag)`,
        {
          resultId: [T.guid, crypto.randomUUID()], id: [T.guid, bookingId], vetId: [T.guid, vetId], sort: [T.int, i],
          test: [T.str(150), x.testName], indicator: [T.str(100), x.indicator], value: [T.str(100), x.value],
          unit: [T.str(40), x.unit], ref: [T.str(100), x.refRange], note: [T.str(300), x.note],
          kind: [T.vstr(8), x.kind], flag: [T.vstr(8), x.flag]
        }
      );
    }
  },
  async addRevision(tx, r) {
    await tx.exec(
      `INSERT INTO dbo.Record_Revisions (RevisionId, BookingId, Kind, VetId, ContentJson, ReplacedAt)
       VALUES (@rid, @id, @kind, @vetId, @json, @at)`,
      { rid: [T.guid, crypto.randomUUID()], id: [T.guid, r.bookingId], kind: [T.vstr(12), r.kind], vetId: [T.guid, r.vetId],
        json: [T.max, JSON.stringify(r.rows)], at: [T.dt, new Date(r.replacedAt)] });
  },
  async listRevisions(bookingId, runner = db) {
    return (await runner.query(
      'SELECT Kind, ContentJson, ReplacedAt FROM dbo.Record_Revisions WHERE BookingId = @id ORDER BY ReplacedAt',
      { id: [T.guid, bookingId] }
    )).map((r) => ({ kind: r.Kind, replacedAt: new Date(r.ReplacedAt).toISOString(), rows: JSON.parse(r.ContentJson) }));
  },
  async listAttachments(bookingId, runner = db) {
    return (await runner.query(
      'SELECT * FROM dbo.Booking_Attachments WHERE BookingId = @id ORDER BY CreatedAt',
      { id: [T.guid, bookingId] }
    )).map(mapAtt);
  },
  async getAttachment(bookingId, attachmentId, runner = db) {
    const r = (await runner.query(
      'SELECT * FROM dbo.Booking_Attachments WHERE BookingId = @id AND AttachmentId = @aid',
      { id: [T.guid, bookingId], aid: [T.guid, attachmentId] }
    ))[0];
    return mapAtt(r) || null;
  },
  async addAttachment(tx, a) {
    await tx.exec(
      `INSERT INTO dbo.Booking_Attachments (AttachmentId, BookingId, UploadedBy, Title, FileKey, Mime, SizeBytes)
       VALUES (@aid, @id, @by, @title, @key, @mime, @size)`,
      {
        aid: [T.guid, a.id], id: [T.guid, a.bookingId], by: [T.guid, a.uploadedBy], title: [T.str(150), a.title],
        key: [T.str(260), a.key], mime: [T.vstr(60), a.mime], size: [T.int, a.size]
      }
    );
  },
  async removeAttachment(tx, attachmentId) {
    await tx.exec('DELETE FROM dbo.Booking_Attachments WHERE AttachmentId = @aid', { aid: [T.guid, attachmentId] });
  }
});
