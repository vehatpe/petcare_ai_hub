# Luồng duyệt tri thức RAG (S28 — F-2)

Tài liệu này mô tả cơ chế nạp (ingest), duyệt, và phục vụ tài liệu tri thức RAG trong hệ thống PetCare AI Hub.

---

## 1. Luồng Ingest (nạp tài liệu)

```
docs/knowledge-base/*.md
       │
       ▼
  parseFrontmatter(content)
  → { title, body, frontmatterReviewStatus? }
       │
       ▼
  splitIntoChunks(body)   ← chia theo heading/đoạn văn
       │
       ▼
  computeRevision(title, chunks)
  → SHA-256 hex của "title\0chunk[0]\0chunk[1]\0..."
       │
       ▼
  findDoc(slug)  ← tìm doc hiện có trong DB
       │
       ├── Không tìm thấy → embed tất cả chunk → replaceDoc (pending)
       │
       └── Tìm thấy:
             revision khớp? ──YES──► bỏ qua (giữ nguyên trạng thái approved/rejected)
                   │
                  NO
                   ▼
             embed tất cả chunk → replaceDoc (pending, reset ReviewedBy/ReviewedAt)
```

**Lưu ý quan trọng:**
- Ingest **không bao giờ** dùng `reviewStatus` từ frontmatter để ghi vào DB. Trường này bị bỏ qua hoàn toàn. Nếu frontmatter có `reviewStatus`, một cảnh báo được in ra stdout nhưng quá trình tiếp tục bình thường.
- Slug được lấy từ tên file (không có phần mở rộng `.md`). Slug phải ≤ 50 ký tự (giới hạn của `AuditLog.TargetId`); slug dài hơn báo lỗi và dừng.
- `--dry-run`: chia chunk, tính revision, không gọi Gemini API, không ghi DB.
- `--force`: bỏ qua so sánh revision, luôn embed lại và ghi DB (đặt về `pending`).

### Idempotency của ingest

| Tình huống | Hành động ingest | ReviewStatus sau |
|-----------|-----------------|-----------------|
| Doc mới chưa có trong DB | Embed + replaceDoc | `pending` |
| Doc đã có, nội dung **không thay đổi** | Bỏ qua (không gọi Gemini) | Giữ nguyên (`approved`/`rejected`/`pending`) |
| Doc đã có, nội dung **thay đổi** | Embed + replaceDoc | `pending` |
| `--force` (bất kể nội dung) | Embed + replaceDoc | `pending` |

---

## 2. Revision là gì và tại sao cần nó?

**`revision`** = `SHA-256(title + "\0" + chunks.join("\0"))` — hex 64 ký tự.

Mục đích:
1. **Phát hiện thay đổi nội dung** khi ingest (tránh gọi Gemini không cần thiết).
2. **Bảo vệ chống concurrent edit**: khi Admin duyệt, server so sánh `revision` trong request với `revision` hiện tại trong DB. Nếu không khớp (ví dụ: nội dung đã được ingest lại từ lúc Admin mở trang), server trả `409 stale_revision` và Admin phải reload để lấy `revision` mới.

```
Admin A: GET /admin/knowledge/nutrition-basics  → revision = "aaa..."
         [Lúc này dev ingest lại tài liệu]
Admin A: POST .../approve { revision: "aaa..." } → 409 stale_revision (revision hiện tại là "bbb...")
Admin A: GET /admin/knowledge/nutrition-basics  → revision = "bbb..."
Admin A: POST .../approve { revision: "bbb..." } → 200 OK
```

---

## 3. Luồng duyệt (Approve / Reject)

```
POST /admin/knowledge/:slug/approve
  { revision: "aaa..." }

       │
       ▼
  Kiểm tra slug ≤ 50 ký tự → 404 nếu không
  findDoc(slug) → 404 nếu không tìm thấy
       │
       ▼
  Mở transaction (SERIALIZABLE)
  SELECT ... WITH (UPDLOCK, HOLDLOCK) ← khóa slug
       │
       ├── revision không khớp → ROLLBACK → 409 stale_revision
       ├── tất cả chunk đã approved → ROLLBACK → 409 already_reviewed
       │
       └── UPDATE Knowledge_Chunks SET ReviewStatus='approved',
                ReviewedBy=adminId, ReviewedAt=NOW()
           WHERE DocSlug=slug
           INSERT AuditLog (Action='knowledge_approved', TargetType='knowledge_doc', TargetId=slug,
                            Detail=JSON({ slug, chunks: N }) — KHÔNG có nội dung tài liệu)
           COMMIT
                │
                ▼
          aiRagService.invalidateCache()  ← xóa cache embedding
```

---

## 4. Cache TTL và multi-instance

Khi `RAG_CACHE_TTL_MS > 0`, embedding được cache trong bộ nhớ của từng process.  
Sau khi Admin duyệt một tài liệu, `invalidateCache()` xóa cache của **instance hiện tại**.  
Các instance khác chỉ thấy chunk mới được approved sau khi TTL của chúng hết hạn tự nhiên.

**Khuyến nghị cho production multi-instance:** Đặt `RAG_CACHE_TTL_MS` ngắn (ví dụ: `30000` = 30 giây) hoặc tắt cache (`0`) để đảm bảo nhất quán sau khi duyệt.

---

## 5. Quy trình kích hoạt cho production

1. Chạy migration 011: `cd backend && node scripts/migrate.js`
2. Nạp tài liệu: `node scripts/ingest-knowledge.js` (cần `GEMINI_API_KEY` + DB)
3. Đăng nhập với tài khoản Admin, vào **Admin Dashboard → Tri thức RAG**
4. Xem từng tài liệu, đọc nội dung chunk, duyệt hoặc từ chối
5. Sau khi ít nhất 1 tài liệu được duyệt, đặt `RAG_REQUIRE_APPROVED=true` trong `.env` và restart server
6. AI chat sẽ chỉ truy vấn các chunk có `ReviewStatus='approved'`

**Khi tài liệu được cập nhật:**
- Chạy lại `node scripts/ingest-knowledge.js`
- Tài liệu thay đổi sẽ về `pending`; Admin cần duyệt lại
- Tài liệu không thay đổi giữ nguyên `approved` — không cần duyệt lại

---

## 6. Giới hạn kỹ thuật

| Thuộc tính | Giá trị |
|-----------|---------|
| Slug tối đa | 50 ký tự (giới hạn `AuditLog.TargetId`) |
| DocSlug trong `Knowledge_Chunks` | 100 ký tự |
| `ReviewedBy` FK | NO CASCADE — Admin đã duyệt không thể xóa cứng khi chunk còn |
| `AuditLog.Detail` | JSON string; không chứa nội dung tài liệu |
| Trạng thái hợp lệ | `pending`, `approved`, `rejected` |

---

## 7. Files liên quan

| File | Mục đích |
|------|---------|
| `database/migrations/011_Knowledge_Review.sql` | Schema: thêm `ReviewedBy`, `ReviewedAt`, index |
| `backend/src/utils/compute-revision.js` | Tính SHA-256 revision |
| `backend/src/models/knowledge.model.js` | `listDocs`, `getDoc`, `findDoc`, `replaceDoc`, `reviewDoc` |
| `backend/src/models/admin.model.js` | `overview()` với SQL COUNTs |
| `backend/src/services/knowledge-review.service.js` | Business logic: approve, reject, ingest idempotency |
| `backend/src/controllers/knowledge-review.controller.js` | HTTP handler |
| `backend/src/routes/index.js` | 5 routes mới (slugParam middleware + admin-only guard) |
| `backend/scripts/ingest-knowledge.js` | Nạp tài liệu với idempotency |
| `backend/scripts/smoke-knowledge-review.js` | Kiểm thử smoke trên SQL Server thật |
| `backend/tests/knowledge-review.test.js` | Unit test (fake-models) |
| `docs/api/api-documentation.md` | Tài liệu API (5 routes F-2) |
