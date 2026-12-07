'use strict';
/**
 * Fixture dùng chung cho các smoke chạy trên SQL Server THẬT (DOC-BE).
 * - completeVetProfile: điền trường chuyên môn + chèn dòng Vet_Documents bằng KHÓA GIẢ (không có tệp thật)
 *   để vượt cổng `profile_incomplete` của POST /vet/facilities/requests.
 * - addRenewalRow: chèn dòng license_renewal giả để vượt cổng `renewal_document_required` khi xin gia hạn CCHN.
 * - deleteVetDocs: PHẢI chạy TRƯỚC khi xóa Users (FK không cascade).
 * `q(text, inputs)` là hàm truy vấn của smoke (inputs: { name: [type, value] }).
 */
const sql = require('mssql');

async function upsertDoc(q, vetId, type) {
  await q(
    `IF NOT EXISTS (SELECT 1 FROM dbo.Vet_Documents WHERE VetId = @v AND DocType = @t)
       INSERT INTO dbo.Vet_Documents (VetId, DocType, FileKey, Mime) VALUES (@v, @t, @k, 'application/pdf')`,
    { v: [sql.UniqueIdentifier, vetId], t: [sql.VarChar(20), type], k: [sql.VarChar(200), `vet-docs/smoke-fixture-${String(vetId).slice(0, 8)}-${type}.pdf`] }
  );
}

async function completeVetProfile(q, vetId) {
  await q(
    `UPDATE dbo.Users SET Specialty = COALESCE(Specialty, N'Smoke chuyên khoa'),
            Qualifications = COALESCE(Qualifications, N'Smoke bằng cấp'),
            ExperienceYears = COALESCE(ExperienceYears, 1)
     WHERE UserId = @v AND Role = 'vet'`,
    { v: [sql.UniqueIdentifier, vetId] }
  );
  await upsertDoc(q, vetId, 'practice_license');
  await upsertDoc(q, vetId, 'degree');
}

async function addRenewalRow(q, vetId) {
  await upsertDoc(q, vetId, 'license_renewal');
}

async function deleteVetDocs(q, vetId) {
  await q('DELETE FROM dbo.Vet_Documents WHERE VetId = @v', { v: [sql.UniqueIdentifier, vetId] });
}

module.exports = { completeVetProfile, addRenewalRow, deleteVetDocs };
