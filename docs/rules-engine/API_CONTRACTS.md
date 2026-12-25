# Hợp đồng API đề xuất

> [Phase 1A · Đồng bộ và duyệt Inbox](PHASE_1A.md) · [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Chưa triển khai lên Supabase.

[Kiến trúc](ARCHITECTURE.md) · [Phân quyền](ADMIN_DASHBOARD.md) · [Chuyển đổi](MIGRATION_PLAN.md)

## Shortcut

Giữ `POST /functions/v1/bank-webhook`, Content-Type application/json và x-api-key. Trong [handler Phase 1B cục bộ](../../supabase/functions/bank-webhook/handler.ts), raw_message bắt buộc, sender_app và title tùy chọn. Mã cá nhân xác định tài khoản qua server. Chỉ khóa cũ yêu cầu user_id. Nếu gửi kèm user_id thì phải đúng chủ. Mã cá nhân có giới hạn 60 yêu cầu trong một phút, vượt ngưỡng trả 429. OPTIONS phục vụ CORS. Các phương thức khác trả 405. Dữ liệu sai trả 400, khóa sai trả 401, sai chủ trả 403, vượt kích thước trả 413, lỗi tra cứu hoặc lưu trả 503.

Khi nhận HTTP 200 với `success: true`, Shortcut phân biệt các trường hợp sau.

| Phản hồi Phase 1A | Ý nghĩa |
|---|---|
| `data.id` và `data.status: "pending"` | Đã tạo gợi ý chờ người dùng duyệt. Chưa ghi sổ. |
| `pending: true` và `code: "BANK_PENDING"` | Ngân hàng đang xử lý. Chưa lưu mục inbox. Cần nhận thông báo hoàn tất riêng. Webhook không tự kiểm tra lại. |
| `ignored: true` hoặc `duplicate: true` | Không tạo gợi ý mới. |

## Đề xuất cho giai đoạn tiếp theo

**Đề nghị tương thích**. Khóa cá nhân ngẫu nhiên cấp một lần sau khi đăng nhập, chỉ có quyền gửi thông báo, có thể thu hồi và xoay khóa. Giới hạn tần suất theo nguồn trước xác thực và theo credential, chủ sau xác thực. Khóa cũ chỉ chấp nhận tạm khi có đúng một chủ đã xác nhận phía server, giá trị không phải fallback trong mã, có ngày hết hạn và được phê duyệt. Nếu đã phân phối chung hoặc chưa rõ chủ, phải cấp khóa mới. Không thể phân biệt nhiều người bằng cùng một bí mật và user_id tự khai. Chưa đổi verify_jwt trong Phase 0. Giữ cơ chế xác thực riêng chỉ ở webhook nếu tiếp tục cần x-api-key. Mọi endpoint ứng dụng và admin yêu cầu JWT hợp lệ và kiểm tra quyền phía server theo [Supabase Auth](https://supabase.com/docs/guides/functions/auth).

| Trường | Hợp đồng tiếp nhận mới |
|---|---|
| raw_message | Chuỗi bắt buộc, tối đa mặc định 4096 ký tự Unicode. Giới hạn toàn bộ body đề xuất 32 KiB kể cả trường hợp không có Content-Length. |
| user_id | UUID cũ được phép gửi kèm. Chỉ đối chiếu với chủ credential. Không khớp thì 403, không ghi. |
| sender_app, title, bank_code | Chuỗi tùy chọn, giới hạn lần lượt 128, 256 và 32 ký tự. Chỉ là tín hiệu nhận diện. |
| event_id | Chuỗi opaque tùy chọn tối đa 128 ký tự, ổn định qua retry, không chứa thông tin ngân hàng. Không tự tạo ID mới mỗi lần gửi lại. |
| received_at | ISO 8601 có offset tùy chọn. Tách thời điểm nhận thực tế của server khỏi thời điểm khai báo và ngày giao dịch. |

Ví dụ dữ liệu giả, không có khóa.

```json
{
  "raw_message": "DEMO OUT -100,000 VND|SHOP=CAFE DEMO|",
  "user_id": "00000000-0000-4000-8000-000000000001",
  "sender_app": "DEMO_APP",
  "event_id": "fixture-event-01"
}
```

Giữ success, data.id, data.status, ignored, duplicate, message và kiểu HTTP cho các nhánh hợp lệ. Lập danh sách trường data mà Shortcut thật cần trước khi thu hẹp. raw_message nếu còn cần chỉ trả bản tóm tắt đã lọc. Không echo OTP, khóa, metadata tài chính hoặc lỗi SQL. Thêm processing_id và code cho client hỗ trợ. Ví dụ khi đã bật mẫu ở môi trường thử và còn thiếu ví.

```json
{
  "success": true,
  "processing_id": "00000000-0000-4000-8000-000000000002",
  "data": {"id": "00000000-0000-4000-8000-000000000003", "status": "pending"},
  "code": "ACCOUNT_UNMAPPED"
}
```

- Trả 200 ignored cho thông báo bị loại an toàn, không kèm nội dung nhạy cảm. Trả 200 duplicate khi có kết quả đã commit, không insert thêm. Sự kiện yếu bị nghi trùng vẫn chuyển pending để người dùng quyết định.
- Lỗi trả error dạng chuỗi đã lọc, code ổn định và retryable. 400 INVALID_INPUT, 401 AUTH_INVALID, 403 OWNER_MISMATCH, 405 METHOD_NOT_ALLOWED, 409 EVENT_CONFLICT, 413 TOO_LARGE, 429 RATE_LIMITED, 503 RETRY_LATER. Khi claim đang chạy, chờ giới hạn rồi trả 503 kèm Retry-After. Chỉ retry lỗi tạm thời, giữ event_id. Chưa biết Shortcut cũ có retry hay không, cần thử thực tế trước chuyển đổi.

## Ứng dụng và ghi sổ

Các RPC dưới đây là hợp đồng dự kiến, chưa tồn tại. Tất cả ID tham chiếu đều kiểm tra cùng chủ kể cả khi client gửi ID hợp lệ về cú pháp.

| Giao diện | Đầu vào → kết quả |
|---|---|
| issue_shortcut_credential, revoke_shortcut_credential | label, thời hạn → token hiển thị một lần. Thu hồi theo credential_id của chủ. |
| get_inbox_review | inbox_id → bản trích an toàn, số tiền nguyên dạng chuỗi, ví gợi ý, lý do, xung đột, revision. Phân trang danh sách theo status, created_at và id. |
| approve_inbox | inbox_id, expected_revision, request_id, amount_minor, currency, type, wallet_id, to_wallet_id, category_id, date, note, xác nhận bổ sung → transaction_id, status, revision. |
| reject_inbox, restore_inbox | inbox_id, expected_revision → trạng thái và revision mới. Chỉ pending → rejected, rejected chưa gắn giao dịch → pending. |
| confirm_account_match, set_category_mapping | mapping đã xác nhận và revision → mapping đúng chủ. Không suy loại thẻ từ network. |
| manage_user_rules, preview_user_rule | thao tác CRUD, bật/tắt, sắp xếp hoặc xem trước với mẫu giả → revision, validation và matchedFields. Cấm regex cá nhân. |

```mermaid
sequenceDiagram
    participant M as Mobile
    participant R as approve_inbox
    participant DB as PostgreSQL
    M->>R: JWT, inbox_id, revision, request_id, dữ liệu đã duyệt
    R->>DB: Khóa inbox, sự kiện, ví theo thứ tự cố định
    alt Đã duyệt và cùng yêu cầu
        DB-->>M: Trả transaction_id cũ
    else Khác chủ, xung đột hoặc dữ liệu không hợp lệ
        DB-->>M: Hủy thay đổi và yêu cầu tải lại
    else Hợp lệ
        R->>DB: INSERT transactions với UUID inbox chính
        DB->>DB: Trigger số dư, UPDATE inbox và event cùng transaction
        DB-->>M: Commit và trả transaction_id
        M->>M: syncData theo tài khoản
    end
```

Trong RPC lưu request_id và dấu kiểm tra nội dung đã chuẩn hóa trong details_private cùng kết quả. So khớp trước khi kiểm tra revision cho replay thành công. Nếu đã có giao dịch từ client cũ, đối chiếu chủ, trạng thái xóa và dữ liệu thực trước khi liên kết. Không coi mọi 23505 là thành công. Với transfer, xác nhận ví khác nhau, cùng chủ, đang hoạt động, đủ số dư theo nghiệp vụ và kiểm tra cặp đã ghi. Không gọi thêm transfer_money sau insert. Với nhánh giữ hộ cần đưa bút toán phụ vào cùng RPC có khóa retry riêng hoặc tạm ẩn tùy chọn đó riêng cho inbox mới.

## Quản trị

Một Edge Function `/functions/v1/admin-rules` với router nội bộ. Xác minh JWT, tra membership hiện hành và quyền thao tác trước truy vấn. Trạng thái phía server là nguồn quyết định. Không truyền service key vào trình duyệt. Chỉ cho phép origin dashboard đã cấu hình. Dữ liệu nhạy cảm dùng Cache-Control no-store.

| Method và đường dẫn tương đối | Nội dung |
|---|---|
| GET /overview, /versions, /versions/{id}, /audit | Bộ lọc thời gian, ngân hàng, version, limit tối đa 100, cursor ổn định. Trả items, nextCursor hoặc số liệu tổng hợp. |
| GET /drafts/{id}, PATCH /drafts/{id} | Đọc, cập nhật các trường cho phép với If-Match revision. Kiểm tra lại toàn bộ cấu hình và trả revision mới. |
| POST /validate, /regression, /playground | draftId + revision hoặc versionId, fixtureId hoặc mẫu đã lọc, templateCode tùy chọn. Trả field errors, trace, kết quả so sánh và test digest. Không nhận user_id thật. |
| POST /publish, /rollback | requestId, expectedActiveVersion, mô tả, draftId + revision + testDigest hoặc targetVersion. Trả version, checksum, publishedAt. Chống lặp request theo actor và requestId trong audit. |
| POST /samples, PATCH /samples/{id} | Lưu test case đã làm sạch, thay trạng thái mẫu chia sẻ. Lưu là hành động độc lập sau preview. |
| PATCH /ai, POST /ai/test | Chỉ cấu hình không bí mật. Test riêng cần quyền, đồng ý rõ, dữ liệu giả, hạn mức riêng và audit. |
| GET /admins, PATCH /admins/{id} | OWNER quản lý vai trò, kiểm tra revision và bảo vệ OWNER cuối cùng. |

Lỗi 401 hết phiên, 403 thiếu quyền, 404 không có tài nguyên được xem, 409 revision đã đổi, 422 cấu hình sai kèm đường dẫn field, 429 vượt giới hạn. Lỗi bất ngờ chỉ có mã tra cứu. Chỉ xem thử không bao giờ chuyển thành ghi thật thông qua cờ do client đặt.
