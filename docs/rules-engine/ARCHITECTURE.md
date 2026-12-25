# FinTrackPro · Đánh giá và thiết kế thông báo ngân hàng

> [Phase 1A · Mã đã sửa, migration và kết quả kiểm thử cục bộ](PHASE_1A.md). Chưa triển khai lên Supabase.

**Phase 0 • 19/12/2026 • Mốc mã nguồn d30beaf • Mốc phân tích trước Phase 1A**

**Khuyến nghị** giữ `bank-webhook` và hộp thư hiện tại. Trước khi cho nhiều người sử dụng, cần ràng buộc khóa Shortcut với chủ sở hữu, cô lập đồng bộ và sửa quy đổi tiền. Bản thử đầu tiên chỉ gợi ý, người dùng duyệt từng giao dịch. Chỉ mở tự động ghi sau khi chứng minh được tính chính xác của từng mẫu.

| Bạn cần xem | Tài liệu |
|---|---|
| Hiện trạng, luồng thực tế, rủi ro và kiến trúc mới | Tài liệu này |
| Bảng, quan hệ, quyền dữ liệu và ERD | [DATABASE_SCHEMA](DATABASE_SCHEMA.md) |
| 21 bước, cấu hình JSON, tiền, đối soát, snapshot và cache | [RULES_ENGINE](RULES_ENGINE.md) |
| Shortcut, phản hồi, duyệt, API quản trị và cá nhân | [API_CONTRACTS](API_CONTRACTS.md) |
| Sitemap, phân quyền và giao diện | [ADMIN_DASHBOARD](ADMIN_DASHBOARD.md) |
| Phạm vi, file dự kiến, ước lượng và quyết định cần duyệt | [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) |
| Thứ tự chuyển đổi và quay lui | [MIGRATION_PLAN](MIGRATION_PLAN.md) |
| Tình huống kiểm thử và tiêu chí chấp nhận | [TESTING](TESTING.md) |
| Môi trường, phát hành và vận hành | [DEPLOYMENT](DEPLOYMENT.md) |

## Độ tin cậy của phân tích

Đã đọc source, cấu hình, schema lưu trong Git và migration hiện có. README là hướng dẫn React Native mặc định. Không thấy AGENTS.md, bộ types được sinh từ PostgreSQL, bản xuất Shortcut, bộ fixture ngân hàng, rules.json, parser.mjs, classify.mjs hay ứng dụng admin. Có kiểu viết tay và schema WatermelonDB. Thông tin phía iPhone được suy từ yêu cầu và hợp đồng webhook. Chưa biết Shortcut đọc trường nào của phản hồi, có ID ổn định hay gửi kèm tiêu đề hay không.

Ngày 19/12/2026 đã dùng Supabase CLI và psql để [đối chiếu metadata trên dự án liên kết](DATABASE_SCHEMA.md) trong giao dịch chỉ đọc. Xác nhận PostgreSQL 17.6, cả 8 bảng public bật RLS, 12 thân hàm khớp repo, trigger Auth và quyền thực thi RPC. Migration 20261123000000 có ở cả hai phía. Không đọc bản ghi tài chính, gọi RPC nghiệp vụ, thay đổi schema hay triển khai dịch vụ.

CLI liệt kê bốn Edge Functions đang hoạt động gồm bank-webhook v13, ai-assistant v21, ai-transaction v38 và daily-reminder v9. Không thấy push-notification trong danh sách. Chưa so nội dung gói Edge đã deploy với mã local hay kiểm tra giá trị secret. Các phát hiện về parser và khóa webhook bên dưới dựa trên mã trong repo.

## Kiến trúc và luồng hiện tại

- [package.json](../../package.json) dùng Yarn, React Native 0.83.1, React 19.2, TypeScript, Redux Toolkit, React Navigation, Restyle, i18next, bottom sheet và WatermelonDB trên SQLite. [Google Sign-In](../../src/services/auth/auth.service.ts) chuyển ID token cho Supabase Auth. [Client](../../src/lib/supabase.ts) lưu session bằng AsyncStorage, hỗ trợ khởi động offline. Quyền ghi từ server phải xác minh lại danh tính.
- [Home](../../src/screens/Home/Home.tsx) mở [TransactionInboxBottomSheet](../../src/components/modals/TransactionInboxBottomSheet.tsx). Khi có mạng, focus hoặc refresh sẽ tải 100 mục mới nhất chung ba trạng thái. Bộ đếm lọc tại máy nên có thể thiếu mục cũ. [Realtime](../../src/hooks/useWalletsRealtime.ts) lắng nghe wallets. Hộp thư được truy vấn trực tiếp, nằm ngoài [năm bảng local](../../src/models/schema.ts).
- [bank-webhook](../../supabase/functions/bank-webhook/index.ts) là parser và nơi ghi inbox. [push-notification](../../supabase/functions/push-notification/index.ts) mới trả lời chào. daily-reminder dùng Firebase cho nhắc nhở. ai-assistant và ai-transaction dùng Gemini cho luồng khác, có nhánh ghi sổ. Không gọi chúng từ engine ngân hàng. [Nhập nhanh trên thiết bị](../../src/services/ai/parseTransactionInput.ts) có mẫu kiểm tra đầu ra hữu ích.
- [schema.sql](../../supabase/schema.sql) có 8 bảng public. Một [migration chống trùng](../../supabase/migrations/20261123000000_deduplicate_bank_notifications.sql) cũng xuất hiện trong schema. Không thể chỉ chạy migration đó để dựng DB trống.

```mermaid
sequenceDiagram
    participant S as iPhone Shortcut
    participant W as bank-webhook
    participant P as PostgreSQL
    participant A as React Native
    participant L as WatermelonDB
    S->>W: x-api-key, raw_message, user_id, sender_app tùy chọn
    W->>W: Kiểm tra khóa, nhận diện nguồn, regex
    alt Tiền vào theo heuristic hoặc thiếu số tiền
        W-->>S: 200 ignored
    else Có giá trị chi
        W->>P: Tìm ví và danh mục theo tên trong user_id nhận được
        W->>P: INSERT transaction_inbox pending
        P->>P: Trigger chống trùng trước insert
        P-->>W: Một dòng hoặc rỗng
        W-->>S: 200 data hoặc duplicate
    end
    A->>P: SELECT inbox khi online
    alt Người dùng duyệt
        A->>P: Đọc lại pending
        A->>P: INSERT transactions với id của inbox
        P->>P: Trigger cập nhật số dư ví
        A->>P: UPDATE inbox approved kèm transaction_id
        A->>P: syncData qua pull_data và push_data
        A->>L: Đồng bộ thay đổi
    else Từ chối hoặc khôi phục
        A->>P: pending sang rejected hoặc ngược lại
    end
```

### Điều đáng giữ

1. Webhook ưu tiên sender_app, thử nội dung khi thiếu, nhận Sacombank và MBBank, dùng dấu cộng đi cùng số và ranh giới Unicode. Có thể chuyển các trường hợp này thành ca hồi quy. Dấu `|GD:` đơn lẻ chưa đủ để xác minh ngân hàng.
2. Inbox đã chứa ví nguồn, ví đích, danh mục, metadata và liên kết giao dịch. [approveInbox](../../src/services/inbox/inbox.service.ts) dùng cùng UUID và có xử lý lỗi trùng khóa 23505. Giữ định danh cho lần thử lại và đưa thao tác duyệt vào một transaction DB.
3. [Trigger số dư](../../supabase/schema.sql#L78) và [logic local](../../src/services/watermelondb/wmTransaction.service.ts) cùng quy ước chi tăng nợ credit, tiền vào giảm nợ. [CreditPayment](../../src/screens/Wallet/CreditPayment.tsx) có thể chia trả nợ thành hai transfer từ ví thanh toán và hũ. [WalletTransferContent](../../src/components/forms/WalletTransferContent.tsx) hỗ trợ hai ví. Không cập nhật số dư thêm trong engine.
4. [validateTransactionDraft](../../src/services/ai/validateTransactionDraft.ts) kiểm tra giá trị và ID theo tập được phép. Tái dùng cách kiểm tra, tránh phụ thuộc React Native trong Deno. Có thể giữ cơ chế khóa đồng bộ của [syncData](../../src/services/sync/syncDataSupabase.ts) sau khi phân tách theo tài khoản.

## Phát hiện theo độ ưu tiên

| Mức | Bằng chứng trong repo | Hậu quả và hướng xử lý |
|---|---|---|
| P0 | [config.toml](../../supabase/config.toml#L386) đặt verify_jwt=false cho webhook. [Dòng 15–32](../../supabase/functions/bank-webhook/index.ts#L15) có khóa chung và giá trị mặc định trong mã. [Dòng 187–245](../../supabase/functions/bank-webhook/index.ts#L187) dùng service role với user_id từ body | Ai giữ khóa có thể chỉ định chủ inbox khác nếu triển khai đúng mã này. Bỏ mặc định, xoay khóa, suy ra chủ từ credential riêng và từ chối khi ID gửi kèm khác chủ. |
| P0 | Đã xác nhận trên DB rằng [pull_data](../../supabase/schema.sql#L285) và [push_data](../../supabase/schema.sql#L419) là SECURITY DEFINER, owner postgres có BYPASSRLS. Cả anon và authenticated đều có EXECUTE. Pull chỉ lọc thời gian, push nhận tên bảng và dữ liệu động | Có nguy cơ đọc hoặc ghi chéo tài khoản kể cả khi bật RLS. Ưu tiên thu hẹp quyền gọi và sửa kiểm tra chủ trước khi mở nhiều tài khoản. Chỉ cho phép 5 bảng sync, kiểm tra owner cả khi cập nhật, xóa, upsert và theo cha của installment_items. |
| P0 | [Parser tiền](../../supabase/functions/bank-webhook/index.ts#L85) bỏ mọi dấu phân cách, làm tròn khi ≥ 1.000, giữ nguyên khi nhỏ hơn. [formatVND](../../src/helpers/currency.helper.ts) nhân 1.000 | Với đầu vào giả 500 VND, inbox có thể hiển thị 500.000 ₫. Với 1.500 VND, kết quả thành 2.000 ₫. Dùng số nguyên VND và chuyển đơn vị chính xác đúng một lần. Không tự sửa lịch sử. |
| P0 | [Dữ liệu ghi](../../supabase/functions/bank-webhook/index.ts#L174) gồm raw_message, account_number, balance_after, note tự do. Chưa lọc OTP trước regex tiền. [Sync](../../src/services/sync/syncDataSupabase.ts#L55) in payload | Chặn OTP trước mọi lưu trữ, chỉ ghi bản tóm tắt an toàn. Loại payload khỏi log máy, log server và phản hồi lỗi. |
| P0 trước đa người dùng | Trigger gọi [check_allowed_email](../../supabase/schema.sql#L60) đang bật trước INSERT trên auth.users, so email mới với một địa chỉ cố định. [SQLite](../../src/models/index.ts) dùng instance chung, [đăng xuất](../../src/screens/Profile/Profile.tsx#L90) xóa session, [tổng quan](../../src/services/watermelondb/func/wmFinanceOverview.ts#L26) thiếu lọc user | Giữ giới hạn đăng ký đến khi cô lập được dữ liệu. Tách database, con trỏ sync, listener và state theo user. Chọn cơ chế mời trước khi mở đăng ký. |
| P1 | [Duyệt](../../src/services/inbox/inbox.service.ts#L59) đọc, insert rồi update riêng. Khi trùng ID chỉ đối chiếu id và user. [Form](../../src/components/forms/TransactionFormContent.tsx#L262) còn có nhánh chuyển giữ hộ sau duyệt | Mất mạng hoặc từ chối đồng thời có thể để giao dịch đã ghi nhưng inbox chưa duyệt. Cần RPC nguyên tử, so khớp nội dung và xử lý riêng nghiệp vụ giữ hộ. |
| P1 | [Parser](../../supabase/functions/bank-webhook/index.ts#L42) bỏ cả một số hoàn tiền, mặc định expense, không trích giờ GD. [Gợi ý](../../supabase/functions/bank-webhook/index.ts#L192) lấy một ví theo tên, danh mục theo ngân hàng hoặc PLX, thiếu lọc ẩn/xóa | Chuyển thành cấu hình có kiểm thử. [Form](../../src/components/forms/TransactionFormContent.tsx#L156) tự chọn cash hoặc ví đầu và đôi khi Ăn uống. Phải yêu cầu xác nhận rõ trước khi trả kết quả chưa chắc chắn cho client. |
| P1 | [Tổng quan DB](../../supabase/schema.sql#L231) tính thu chi theo loại và tháng nhưng thiếu điều kiện deleted_at. [Tổng quan local](../../src/services/watermelondb/func/wmFinanceOverview.ts#L34) lọc dòng đã xóa | Báo cáo có thể lệch sau xóa mềm. Cần đối chiếu hai phía trước khi dùng tổng thu chi làm tiêu chí chuyển đổi. |
| P1 | [Trigger dedup](../../supabase/schema.sql#L497) khóa tư vấn theo user, nguồn, hash NFC rồi so cả chuỗi. Cửa sổ 60 giây, riêng mẫu MBBank có giờ và SD xét toàn lịch sử | Tốt cho retry y hệt. Không bao phủ hai nội dung cùng nghiệp vụ, có thể chặn hai lần mua thật. Thay bằng khóa sự kiện mạnh và đánh dấu nghi trùng khi bằng chứng yếu. |

Các mặc định về quyền dựa trên hướng dẫn [Supabase về hàm DB](https://supabase.com/docs/guides/database/functions), [RLS và service role](https://supabase.com/docs/guides/database/postgres/row-level-security) và [xác thực Edge Functions](https://supabase.com/docs/guides/functions/auth).

## Kiến trúc mục tiêu

```mermaid
flowchart LR
    S[Shortcut] --> W[bank-webhook]
    W --> G[Xác thực và lọc nhạy cảm]
    G --> O[Điều phối]
    O --> E[Rules Engine thuần TypeScript]
    O --> C[Cache riêng từng instance]
    C --> V[(Snapshot đã phát hành)]
    O --> U[(Quy tắc và mapping đúng chủ)]
    O -. Tùy chọn .-> A[Workers AI]
    O --> F[RPC tiếp nhận nguyên tử]
    F --> I[(Events và inbox)]
    M[React Native] --> I
    M --> R[RPC duyệt]
    R --> T[(Transactions và trigger ví)]
    R --> I
    T --> Y[Sync theo user]
    Y --> M
    D[Admin trên Cloudflare Pages] --> H[admin-rules]
    H --> B[(Draft và test)]
    H --> P[Playground không ghi]
    P --> E
    H --> X[RPC publish và rollback]
    X --> V
```

Core nhận input, snapshot, ngữ cảnh cá nhân đã lọc, thời điểm và tùy chọn kết quả AI đã kiểm tra. Core trả quyết định cùng lý do. Chỉ coordinator được gọi mạng, cache và các cổng lưu trữ. Playground dùng context giả lập và không có cổng ghi sổ. Shadow chỉ so sánh sau bộ lọc an toàn và không ghi inbox, event, giao dịch hoặc gọi AI lần hai. Bản đầu dùng PostgreSQL, Edge Functions và bộ nhớ từng instance. Không cần KV, Worker trung gian hoặc VPS.
