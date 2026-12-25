# Kế hoạch và quyết định cần duyệt

> [Phase 1A · Đồng bộ và duyệt Inbox](PHASE_1A.md) · [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Chưa triển khai lên Supabase.

[Đọc đánh giá hiện trạng](ARCHITECTURE.md) · [Chiến lược dữ liệu](DATABASE_SCHEMA.md) · [Chuyển đổi](MIGRATION_PLAN.md)

**Đã triển khai 1A, 1B, [1C và 1C.1](PHASE_1C.md) cục bộ.** Các thay đổi chưa được áp dụng lên server. Mục tiêu thử nghiệm đầu tiên là một Shortcut có chủ xác định, một mục chờ duyệt, một lần duyệt và một thay đổi số dư đúng sau đồng bộ.

| Phần | Phạm vi | Trạng thái |
|---|---|---|
| 1A | Cô lập tài khoản, đồng bộ và duyệt Inbox nguyên tử | Đã kiểm thử cục bộ |
| 1B | Thiết bị đăng nhập, lịch sử IP, cấp và thu hồi khóa webhook | Đã kiểm thử cục bộ |
| 1C | Xử lý xung đột số dư, khôi phục offline, token FCM, cài mới và nâng cấp, duyệt khi tắt đồng bộ, thử lại đăng ký thiết bị | Đã kiểm thử cục bộ, chờ staging |
| 1C.1 | Xung đột khi xóa ví, đối soát giao dịch offline, cảnh báo sau mất phản hồi và FCM khi đăng xuất thất bại | Đã kiểm thử cục bộ, chờ staging |
| 1D | Nền tảng database cho quy tắc, phân quyền quản trị, seed, snapshot, claim sự kiện và kiểm thử | Chưa triển khai |

Nhận diện nội dung, quy đổi từ văn bản, mapping và chống trùng theo đặc điểm thông báo thuộc Phase 2. Giữ cơ chế xác thực, lọc thông tin nhạy cảm, chống trùng hiện có và duyệt thủ công trong Phase 1C.

## Ước lượng

Đơn vị ngày công của một kỹ sư fullstack quen repo. Giả định có staging riêng, nhận được metadata, Shortcut thử và mẫu đã làm sạch đúng lúc. Bao gồm viết test theo từng phase, chưa tính thời gian chờ duyệt, phát hành lên store, xử lý sự cố dữ liệu cũ và thu mẫu ngân hàng bổ sung. Đây là ước lượng lập kế hoạch, chưa cam kết lịch.

| Phase | Phạm vi và tiêu chí kết thúc | Ngày công |
|---|---|---:|
| 0 | Phân tích mã, đối chiếu metadata Supabase chỉ đọc và lập thiết kế | Đã lập tài liệu |
| 1 | Xác minh baseline, bảo vệ sync/RPC, xác thực Shortcut, schema mới, RLS, quyền admin, snapshot, claim và duyệt nguyên tử. DB sạch và nâng cấp đều qua test hai chủ. | 10–16 |
| 2 | Core, schema JSON, giới hạn regex, adapter tiền, mapping, dedup, cache, fixture và trace. Chạy không DB/AI thật. | 10–16 |
| 3 | Gia cố webhook, giữ hợp đồng cũ, cờ chọn writer, shadow, mobile review, tách dữ liệu local và chuyển duyệt RPC. Kiểm tra song song và đổi phiên trên thiết bị. | 10–18 |
| 4 | Admin độc lập, auth, ngân hàng, mẫu, rule, merchant, category code, Playground, version, audit, quyền, tổng quan và unmatched có đồng ý. | 16–26 |
| 5 | Workers AI tùy chọn, quota, bảo vệ dữ liệu, kiểm tra đầu ra, giám sát và trang AI. | 5–9 |
| 6 | CRUD rule cá nhân, sắp xếp, preview, ghi nhớ merchant, xác nhận mapping, giao diện đối soát. | 8–14 |
| 7 | Regression, hiệu năng, rà quyền, diễn tập khôi phục, deployment và tài liệu vận hành. | 5–9 |
| **Tổng** | **Toàn bộ Phase 1–7 theo giả định trên** | **64–108** |

Có thể đánh giá lại sau Phase 2. Ưu tiên luồng từ draft → test → publish → inbox trước AI, dashboard phân tích sâu và mở rộng ngân hàng. Ban đầu dùng hai nguồn có heuristic trong repo là MBBank và Sacombank để dựng ca hồi quy. Không coi đó là hai tích hợp đã xác minh. Các ngân hàng khác có thể đăng ký nhưng hiển thị “Chưa có mẫu”. Chỉ xem xét auto-post ở quyết định riêng sau Phase 7.

## Danh mục file dự kiến

Các đường dẫn bên dưới mô tả kế hoạch tổng thể. Các thay đổi thực tế của từng phần được ghi trong tài liệu 1A, 1B, 1C và 1C.1.

| Phase | Tạo mới | Sửa có giới hạn |
|---|---|---|
| 1 | supabase/migrations/ theo timestamp cho harden_sync, rules_foundation, rules_release, notification_ingest, inbox_review. supabase/tests/ cho grants, RLS, ownership, concurrency. Sinh types từ schema đã xác nhận trong supabase/functions/_shared/database.types.ts. | Làm mới supabase/schema.sql sau khi đối chiếu và duyệt, không sửa migration cũ. |
| 2 | supabase/functions/_shared/rules-engine/ gồm core/pipeline.ts, core/money.ts, core/conditions.ts, core/extraction.ts, core/resolution.ts, core/classification.ts, schemas/, providers/, cache/, tracing/, tests/fixtures/. | supabase/functions/deno.json và lockfile khi cần phụ thuộc đã kiểm chứng. |
| 3 | Adapter credential, persistence, shadow trong _shared/. Test hợp đồng webhook. Lớp chọn kho local theo user và màn cấu hình Shortcut. | supabase/functions/bank-webhook/index.ts, supabase/config.toml nếu cần. src/services/inbox/inbox.service.ts, src/components/modals/TransactionInboxBottomSheet.tsx, src/components/forms/{TransactionFormContent,WalletTransferContent}.tsx, src/services/sync/syncDataSupabase.ts, src/services/watermelondb/func/wmFinanceOverview.ts, src/models/index.ts, src/App.tsx, src/hooks/useWalletsRealtime.ts, src/screens/Profile/Profile.tsx, src/locales/translate.ts. |
| 4 | supabase/functions/admin-rules/index.ts và handlers. admin/package.json, yarn.lock riêng, vite.config.ts, tsconfig.json, src/{components,layouts,features,hooks,services,routes,types,lib}, tests/. | Scope include/exclude trong tsconfig.json, ESLint và Jest của app nếu cần vì glob gốc đang bao cả TS mới. Không đổi dependencies mobile để build admin. |
| 5 | _shared/rules-engine/ai/{provider,privacy,budget}.ts, test doubles, migration usage/budget, admin/src/features/ai-settings/. | Bộ điều phối và UI cấu hình đã có. |
| 6 | Migration user_rules, notification_links trước khi đối soát, src/screens/Rules/, src/services/rules/, API riêng theo chủ. | src/navigation/{RootNavigator.tsx,types.ts}, Profile, form giao dịch và bản dịch. Chỉ thêm migration WatermelonDB nếu quyết định đồng bộ rule offline. |
| 7 | Kiểm thử hồi quy xuyên hệ thống và cấu hình CI theo repo. | Cập nhật chín tài liệu, chỉ dẫn phát hành và quay lui dựa trên kết quả thật. |

Không tạo process-notification song song với bank-webhook. Chỉ thêm migration unmatched khi có chức năng chia sẻ. Cần đưa validation ví và mapping tối thiểu vào Phase 3 để duyệt an toàn, màn quản lý đầy đủ thuộc Phase 6.

## Các quyết định cần chủ dự án xác nhận

| Ưu tiên | Quyết định | Đề xuất mặc định và tác động |
|---|---|---|
| Trước Phase 1 | Có cho phép đưa việc sửa RPC đồng bộ và cô lập phiên local vào phạm vi không? | Có. Đây là điều kiện để hỗ trợ nhiều người dùng an toàn. Chưa tự gỡ giới hạn email. |
| Trước Phase 1 | Khóa Shortcut hiện do một chủ hay nhiều người dùng? Có thể đổi x-api-key một lần không? | Mỗi Shortcut có credential riêng. Chỉ giữ tạm khóa cũ nếu ràng buộc được một chủ. Giữ URL và cấu trúc body. |
| Trước Phase 1 | Giữ đơn vị nghìn đồng và xử lý số dưới 1.000 ra sao? | Giữ NUMERIC theo nghìn, engine dùng số nguyên VND. Không làm tròn. Chặn ghi khi client chưa hỗ trợ chính xác. |
| Trước canary | Có chuyển từ chỉ chi sang nhận cả thu và có yêu cầu cập nhật app không? | Giữ hành vi cũ ở luồng chính ban đầu. Đo thu, hoàn, chuyển trong shadow. Chỉ hiện thêm sau khi client yêu cầu xác nhận rõ và dùng RPC. |
| Trước canary | Người dùng có cần xem nguyên văn thông báo không? | Lưu tóm tắt đã lọc, không lưu nguyên văn mới. Duyệt thời hạn trace 30 ngày, mẫu tự nguyện 14 ngày, audit 365 ngày. Xử lý lịch sử riêng. |
| Trước canary | Đối soát refund, reversal và giữ hộ theo cách nào? | Đối chiếu thủ công, không tự ghi income, không tự sửa giao dịch gốc. Đưa giữ hộ vào RPC hoặc tạm ẩn cho inbox mới. |
| Trước Phase 4 | Ai là OWNER đầu tiên và ai xác nhận mẫu ngân hàng? | Chỉ định danh tính qua quy trình riêng, editor chuẩn bị mẫu, admin/owner duyệt sau regression và bằng chứng đã làm sạch. |
| Trước Phase 5 | Cho phép gửi từ khóa merchant ra ngoài và mức chi nào? | AI tắt, ngân sách bằng 0 cho đến khi duyệt provider, mức chi, đồng ý người dùng và chính sách dữ liệu. |

Đã [đối chiếu schema, quyền và trigger Auth](DATABASE_SCHEMA.md). Còn cần kiểm tra nội dung Edge Function đã triển khai, Shortcut thực tế, độ chính xác số lẻ qua app và mẫu ngân hàng được phép dùng. Chưa có căn cứ xác nhận độ phủ từng ngân hàng hoặc cho phép tự ghi.
