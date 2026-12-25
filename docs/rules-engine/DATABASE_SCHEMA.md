# Dữ liệu, quyền và ERD

> [Phase 1A · Đồng bộ và duyệt Inbox](PHASE_1A.md) · [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Chưa triển khai lên Supabase.

[Kiến trúc](ARCHITECTURE.md) · [Chuyển đổi](MIGRATION_PLAN.md)

## Kết quả đối chiếu Supabase ngày 19/12/2026

Đã đọc catalog PostgreSQL 17.6 của dự án liên kết với chế độ `transaction_read_only=on`. Không truy vấn bản ghi trong bảng ứng dụng hoặc auth.users. Không phát hiện chênh lệch về tên bảng, cột, kiểu, khả năng nhận NULL và mặc định của 8 bảng public so với [schema.sql](../../supabase/schema.sql). Đây là đối chiếu các đối tượng liên quan đến Phase 0, chưa phải bản sao lưu toàn bộ dự án.

| Hạng mục | Kết quả trên dự án liên kết |
|---|---|
| Bảng và cột | 8 bảng, 83 cột. Không có bảng rule hoặc thẻ riêng trong public. Chưa có schema bank_rules. |
| Ràng buộc và chỉ mục | 31 ràng buộc gồm 8 PK, 17 FK, 1 UNIQUE và 5 CHECK. Có 15 chỉ mục ngoài PK, gồm chỉ mục chống trùng theo user, nguồn, nội dung NFC và thời gian nhận. |
| RLS | 8/8 bảng bật RLS, 16 policy. Event trigger ensure_rls đang bật. Phải kiểm tra riêng chính sách trên schema mới. |
| Hàm | Đã so sánh dấu kiểm tra của 12 thân hàm public sau khi bỏ xuống dòng ở hai đầu. Cả 12 khớp repo. |
| Trigger public | 5 trigger đang bật gồm cập nhật updated_at trên categories, wallets, transactions, chống trùng trước khi thêm inbox và cập nhật số dư sau thay đổi transactions. |
| Trigger Auth | Trên auth.users có trigger_check_allowed_email trước INSERT và on_auth_user_created sau INSERT. Cả hai đang bật. Chúng gọi check_allowed_email và handle_new_user. Bản dump chỉ lấy public có định nghĩa hàm nhưng thiếu hai liên kết trigger này. |
| Realtime | Trong public, chỉ wallets thuộc publication supabase_realtime. Inbox vẫn cần tải lại qua API. |
| Migration | Cả local và remote liệt kê đúng một migration 20261123000000. Không chạy lại migration này. |

### Quyền đồng bộ cần xử lý trước

Hai hàm [pull_data](../../supabase/schema.sql#L285) và [push_data](../../supabase/schema.sql#L419) đều dùng SECURITY DEFINER, owner postgres có BYPASSRLS, chưa cố định search_path. Hai role anon và authenticated có USAGE trên public và EXECUTE trên cả hai hàm. Trong mã đã so khớp, pull không lọc theo chủ và push chưa giới hạn các bảng đồng bộ hay kiểm tra đầy đủ chủ của dòng cập nhật. Theo [hướng dẫn Supabase về quyền của hàm](https://supabase.com/docs/guides/database/functions), RLS trên bảng không đủ bảo vệ các đường gọi này.

Hai role cũng có quyền mức bảng rộng trên cả 8 bảng. Có cấu hình quyền mặc định trong public cấp EXECUTE cho hàm mới. Phải rà soát quyền theo role tạo đối tượng và giới hạn EXECUTE ngay khi thêm RPC. Quyền ở PostgreSQL không tự chứng minh mọi thao tác đều được API bên ngoài cho phép. Chưa thử gọi hai RPC bằng phiên ẩn danh, chưa có bằng chứng kết luận đã xảy ra truy cập chéo dữ liệu.

### Cấu trúc hiện tại

Theo [DDL](../../supabase/schema.sql#L647), [khóa ngoại](../../supabase/schema.sql#L918) và [policies](../../supabase/schema.sql#L1002). Các bảng dưới có PK UUID và bật RLS. Đây là lược đồ public, không bao gồm đầy đủ trigger của schema auth.

| Bảng | Trường và hành vi liên quan |
|---|---|
| users | id tham chiếu auth.users, full_name, avatar_url, email. Chủ xem và sửa hồ sơ. Không dùng hồ sơ này để cấp quyền admin. |
| devices | user_id, device_id, device_name, fcm_token, last_seen. Unique theo user và thiết bị. Token FCM không xác thực Shortcut. |
| wallets | user_id, display_name, wallet_type text, initial_balance, current_balance, credit_limit numeric, statement_day, payment_due_day, is_active, deleted_at. [Hằng ứng dụng](../../src/constants/wallet.const.ts) có cash, credit, jar. |
| categories | user_id, name, limit integer, icon, color, deleted_at. Không có mã chung, loại thu/chi hay parent_id. |
| transactions | user_id, wallet_id, to_wallet_id, category_id, amount numeric bắt buộc, type text CHECK income/expense/transfer, note, date timestamptz, deleted_at. Không có currency, merchant, bank reference. FK ví và danh mục có thể null. |
| transaction_inbox | user_id UUID và raw_message text đều bắt buộc. parsed_amount numeric, parsed_type cùng 3 loại, transaction_date mặc định now(), suggested_wallet_id, suggested_to_wallet_id, suggested_category_id, note, sender_app, metadata JSONB, transaction_id. status CHECK pending/approved/rejected, mặc định pending. |
| installments | user_id, wallet_id, total_amount, fee_amount, tenure_months, start_date, status ACTIVE/COMPLETED/CANCELLED, deleted_at. |
| installment_items | installment_id bắt buộc, transaction_id tùy chọn, amount, period_number, due_date, status PENDING/BILLED. Quyền suy từ khoản trả góp. |

RLS cho phép chủ quản lý các dòng cá nhân, gồm quyền sửa và xóa inbox. Chính sách hiện tại không kiểm tra tính hợp lệ của mọi chuyển trạng thái hay đồng sở hữu tất cả FK. Nhiều cột user_id cũ cho phép null. Không coi null là dữ liệu công cộng. Có chỉ mục chủ, ví, danh mục, ngày và inbox theo user/status. Trigger updated_at hiện thấy ở wallets, categories, transactions. WatermelonDB v2 đồng bộ năm bảng tài chính, nhận thời gian mili giây. Giữ nguyên danh sách và giao thức đó.

## Phương án bổ sung

Đề xuất **10 bảng ban đầu**, thêm **5 bảng theo nhu cầu**. Tất cả nằm trong schema riêng `bank_rules` ngoài danh sách API công khai. RPC có giao diện hẹp trong public. Không cấp quyền truy cập trực tiếp cho client vào schema riêng. Dùng UUID cho id trừ singleton. Thời gian kiểu timestamptz, created_at mặc định thời gian server, updated_at do server quản lý cho bản ghi có thể thay đổi. Bảng thuộc cá nhân có user_id NOT NULL FK auth.users. Xử lý xóa tài khoản theo chính sách dữ liệu đã duyệt, tránh cascade làm mất sổ.

| Bảng ban đầu | Trường chính, ràng buộc và lý do |
|---|---|
| admin_users | user_id PK, role CHECK OWNER/ADMIN/EDITOR/VIEWER, enabled, revision. Khóa khi thay đổi chủ cuối cùng. |
| admin_audit_logs | id, actor_id, action, entity_type, entity_id, before_safe, after_safe, request_id, created_at. Chỉ thêm, index actor_id và thời gian. Không lưu token, nội dung test riêng hay raw diff nhạy cảm. |
| rule_drafts | id, name, base_version_id nullable, revision, config JSONB, updated_by. Một tài liệu có các tập banks, identifiers, templates, fields, merchants, aliases, systemCategories, systemRules, settings, ai. Mã trong từng tập duy nhất, kiểm tra tham chiếu khi lưu và publish. |
| rule_test_cases | id, draft_id, code, template_code tùy chọn, sanitized_input JSONB, expected JSONB, revision, updated_by. Unique (draft_id,code). Sửa fixture cũng tăng revision của draft. |
| rule_versions | id, version bigint unique tăng dần, source_draft_id, rollback_of nullable, schema_version, engine_version, payload JSONB, checksum, test_manifest, test_results, description, published_by, published_at. Bất biến, checksum được phép lặp khi rollback. Lưu bộ test đã làm sạch hoặc artifact bất biến theo digest để chạy lại. |
| rule_settings | id singleton, active_version_id nullable trước lần publish đầu, revision, intake_enabled, auto_post_enabled, ai_enabled, min_safe_version. Chỉ lưu con trỏ và công tắc an toàn. Các cấu hình nghiệp vụ nằm trong snapshot. |
| shortcut_credentials | id, user_id, token_digest unique, label, expires_at, revoked_at, last_used_at. Chỉ lưu dấu kiểm tra của token ngẫu nhiên, index theo user. |
| notification_events | id, user_id, credential_id, event_key tùy chọn, payload_digest, snapshot_id tùy chọn, state, lease_until, attempt, bank_code, template_code, reference_key, fingerprint, canonical_event_id tùy chọn, reason_code, trace_safe JSONB, details_private JSONB, duration_ms. Theo dõi việc nhận kể cả khi chưa có inbox. |
| account_matchers | id, user_id, wallet_id, bank_code, instrument_type, network, last4 dạng text bốn số, instrument_digest tùy chọn, confirmed_at, disabled_at. Index (user_id,bank_code,instrument_type,last4). Chỉ unique khi định danh mạnh được xác nhận. Cho phép trùng đuôi. |
| user_category_mappings | id, user_id, system_code, category_id. Unique (user_id,system_code). Kiểm tra danh mục còn hoạt động. Đổi tên không làm mất mapping. |

| Phần mở rộng | Khi cần tạo |
|---|---|
| notification_links | Trước khi hỗ trợ đối soát. id, user_id, event_id, related_event_id hoặc transaction_id, kind, evidence_codes, status, decided_at. CHECK đúng một đích, cấm tự nối, unique theo cặp chuẩn hóa và kind. Khóa hai đầu khi xác nhận, giới hạn mỗi chân chuyển chỉ có một cặp xác nhận. Cho phép nhiều hoàn tiền một phần. |
| unmatched_notifications | Khi có quy trình chia sẻ mẫu. id, sample_fingerprint unique, bank_code, reason, sanitized_sample, occurrence_count, review_status, expires_at. Không đưa user_id hay ID ví vào màn quản trị. Chỉ nhận bản đã duyệt chia sẻ. |
| ai_usage_logs | Phase 5. id, event_id, attempt, user_id, model, input_tokens, output_tokens, estimated_neurons, outcome, latency_ms, budget_day. Unique (event_id,attempt) với attempt là số lần gọi, không lưu prompt hoặc phản hồi thô. |
| ai_daily_budgets | Phase 5. id, day_utc, scope_key, reserved, used, daily_limit. Unique (day_utc,scope_key). Khóa hạn mức toàn hệ thống rồi từng user theo thứ tự, không dựa vào cache. |
| user_rules | Phase 6. id, user_id, priority, enabled, conditions, actions, revision, source, stop_processing. Index (user_id,enabled,priority,id). Lựa chọn ghi nhớ merchant tạo rule exact theo merchant_code, không cần bảng override riêng. |

Gộp cấu hình vào một draft giúp kiểm tra và phát hành đồng thời các thay đổi liên quan đến hai nguồn đã có trong mã. Tách bảng cho bank/template/merchant khi cần nhiều editor sửa đồng thời từng đối tượng, hoặc truy vấn JSONB đã đo được quá chậm. Mã ổn định, không tái sử dụng mã đã ngừng. Mã bank/category trong dữ liệu riêng được xác minh trên snapshot tương ứng, không tạo FK giả tới JSONB. Chưa cần bảng cards, accounts, bản sao categories hay log lưu thông báo gốc.

### Bảng cũ và giao dịch nguyên tử

- **transaction_inbox** thêm `ingest_event_id` UUID nullable unique FK notification_events.id cho sự kiện chính và `review_revision` bigint mặc định 0. Thêm index (user_id,status,created_at desc,id). Kiểm tra chủ của event, cả hai ví, danh mục và transaction. Bổ sung kiểm soát chuyển trạng thái và cập nhật revision. Giữ CHECK, raw_message NOT NULL chứa tóm tắt an toàn cho dòng mới. Không ghi chuỗi trống để né kiểm tra. Thay trigger dedup theo [lộ trình](MIGRATION_PLAN.md).
- **wallets, categories, transactions** giữ nguyên trường và CHECK. Đề xuất unique (user_id,id) làm đích cho FK ghép mới khi cần. Với FK cũ có ON DELETE SET NULL, giữ nguyên FK đơn và bổ sung kiểm tra đồng chủ khi ghi, tránh xóa nhầm user_id. Kiểm tra lại quyền ở RPC và mọi đường ghi thay thế. Không tự đổi đơn vị số tiền, enum hoặc thêm bảng mới vào sync.
- **users, devices, installments, installment_items** giữ cấu trúc. Siết phạm vi RPC sync, kiểm tra quan hệ cha. Không đổi trigger số dư ở bước đầu.
- Unique một phần trên events (user_id,event_key) với key ổn định khác null. Một reference_key mạnh chỉ thuộc một sự kiện chính trong phạm vi user, ngân hàng, instrument, loại chân và miền duy nhất do template xác nhận. Chỉ mục unique có điều kiện cho bản chính có khóa mạnh. Bản phụ tham chiếu trực tiếp bản chính cùng chủ, cấm chuỗi và vòng. Fingerprint có index thường (user_id,fingerprint,created_at), hàng đợi có (state,lease_until), báo cáo có (snapshot_id,bank_code,created_at). Chỉ giữ mã lỗi, version và tên trường trong trace.

## ERD đích

Hai phần cùng dùng AUTH_USERS, TRANSACTION_INBOX, TRANSACTIONS, NOTIFICATION_EVENTS và RULE_VERSIONS. AUTH_USERS biểu thị auth.users, USERS biểu thị public.users. Quan hệ từ code vào payload JSONB được kiểm tra bằng schema. Nét nối thể hiện FK logic, kể cả nhánh dự kiến ở các phase sau.

```mermaid
erDiagram
    AUTH_USERS ||--o| USERS : profile
    AUTH_USERS o|--o{ DEVICES : registers
    AUTH_USERS o|--o{ WALLETS : owns
    AUTH_USERS o|--o{ CATEGORIES : owns
    AUTH_USERS o|--o{ TRANSACTIONS : owns
    AUTH_USERS ||--o{ INSTALLMENTS : owns
    WALLETS ||--o{ INSTALLMENTS : funds
    INSTALLMENTS ||--o{ INSTALLMENT_ITEMS : schedules
    TRANSACTIONS o|--o{ INSTALLMENT_ITEMS : bills
    WALLETS o|--o{ TRANSACTIONS : source
    WALLETS o|--o{ TRANSACTIONS : destination
    CATEGORIES o|--o{ TRANSACTIONS : classifies
    AUTH_USERS ||--o{ TRANSACTION_INBOX : reviews
    WALLETS o|--o{ TRANSACTION_INBOX : suggested_from
    WALLETS o|--o{ TRANSACTION_INBOX : suggested_to
    CATEGORIES o|--o{ TRANSACTION_INBOX : suggested
    TRANSACTIONS o|--o{ TRANSACTION_INBOX : posted_as
    NOTIFICATION_EVENTS o|--o| TRANSACTION_INBOX : primary_event
    AUTH_USERS ||--o{ SHORTCUT_CREDENTIALS : issues
    SHORTCUT_CREDENTIALS o|--o{ NOTIFICATION_EVENTS : authenticates
    AUTH_USERS ||--o{ NOTIFICATION_EVENTS : owns
    NOTIFICATION_EVENTS o|--o{ NOTIFICATION_EVENTS : canonical
    AUTH_USERS ||--o{ NOTIFICATION_LINKS : owns
    NOTIFICATION_EVENTS ||--o{ NOTIFICATION_LINKS : origin
    NOTIFICATION_EVENTS o|--o{ NOTIFICATION_LINKS : peer
    TRANSACTIONS o|--o{ NOTIFICATION_LINKS : original
    AUTH_USERS ||--o{ ACCOUNT_MATCHERS : confirms
    WALLETS ||--o{ ACCOUNT_MATCHERS : resolves
    AUTH_USERS ||--o{ USER_CATEGORY_MAPPINGS : maps
    CATEGORIES ||--o{ USER_CATEGORY_MAPPINGS : target
    AUTH_USERS ||--o{ USER_RULES : authors
```

```mermaid
erDiagram
    AUTH_USERS ||--o| ADMIN_USERS : membership
    ADMIN_USERS ||--o{ ADMIN_AUDIT_LOGS : acts
    ADMIN_USERS ||--o{ RULE_DRAFTS : edits
    ADMIN_USERS ||--o{ RULE_TEST_CASES : edits
    RULE_DRAFTS ||--o{ RULE_TEST_CASES : covers
    RULE_VERSIONS o|--o{ RULE_DRAFTS : base
    RULE_DRAFTS o|--o{ RULE_VERSIONS : source
    ADMIN_USERS ||--o{ RULE_VERSIONS : publishes
    RULE_VERSIONS o|--o{ RULE_VERSIONS : rollback_of
    RULE_VERSIONS o|--o| RULE_SETTINGS : active
    RULE_VERSIONS o|--o{ NOTIFICATION_EVENTS : evaluated_with
    NOTIFICATION_EVENTS ||--o{ AI_USAGE_LOGS : consumes
    AUTH_USERS ||--o{ AI_USAGE_LOGS : scoped_to
    AI_DAILY_BUDGETS {
        uuid id PK
        date day_utc
        text scope_key
        numeric reserved
        numeric used
    }
    UNMATCHED_NOTIFICATIONS {
        uuid id PK
        text sample_fingerprint UK
        jsonb sanitized_sample
        text review_status
    }
```

Hạn mức liên kết logic theo ngày và scope, mẫu chia sẻ tách khỏi sự kiện cá nhân. Giữ membership admin đã vô hiệu để bảo toàn lịch sử. Xóa tài khoản admin cần quy trình ẩn danh actor và chuyển trách nhiệm trước khi gỡ FK, không cascade nhật ký.

## Chính sách truy cập và lưu trữ đề nghị

- Bật RLS trên mỗi bảng mới, thu hồi quyền mặc định PUBLIC/anon/authenticated. Chính sách cho vai trò thực thi tối thiểu. RPC cá nhân dùng auth.uid() đã xác minh, cả USING và WITH CHECK, kiểm tra ID lồng trong JSON. Không nhận owner từ tham số. Ưu tiên invoker khi quyền phù hợp. RPC cần nâng quyền dùng owner chuyên biệt, search_path rỗng, tên đầy đủ và giới hạn EXECUTE. Kiểm tra quyền lại trong transaction, kể cả quyền quản trị.
- Webhook dùng kênh backend riêng chỉ gọi thao tác nhận cần thiết. Ràng buộc credential đang hoạt động với chủ tại commit. JWT admin không được gọi RPC tiếp nhận nội bộ. [Ma trận](ADMIN_DASHBOARD.md) chỉ cho phép quản trị cấu hình và dữ liệu tổng hợp. Tránh view có thể lộ dòng cá nhân. Nhật ký audit ghi cùng transaction thay đổi, tách diff an toàn khỏi payload nhạy cảm.
- Đề xuất giữ trace và usage chi tiết 30 ngày, mẫu tự nguyện 14 ngày, audit 365 ngày. Tách thời hạn chi tiết khỏi khóa retry và liên kết nguồn. Xóa chi tiết bằng cách làm rỗng trường đã hết hạn, giữ khóa tối thiểu khi còn FK hoặc trong kỳ bảo đảm chống trùng. Không tự xóa inbox, giao dịch, bản publish hoặc dữ liệu cũ. Phải duyệt chính sách và kiểm thử job dọn trước khi bật.
