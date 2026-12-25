# Phase 1A · Bản thay đổi chờ duyệt

**Chỉ có ở workspace.** Chưa đẩy migration, chưa triển khai Edge, chưa cấu hình bí mật, chưa mở đăng ký. [Kết quả kiểm tra Supabase](DATABASE_SCHEMA.md) và [kiến trúc Phase 0](ARCHITECTURE.md) mô tả mốc trước thay đổi. Giữ [schema.sql](../../supabase/schema.sql) làm baseline của bộ test. Giai đoạn tiếp theo là [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Cấu hình khóa một chủ bên dưới chỉ dùng cho chế độ tương thích cũ.

Xem [Phase 1C](PHASE_1C.md) để biết thứ tự triển khai hiện hành, cách xử lý xung đột và kiểm thử nâng cấp.

## Ba migration theo thứ tự

1. [Bảo vệ đồng bộ](../../supabase/migrations/20261219000100_secure_mobile_sync.sql) thu hồi quyền anon trên tám bảng và các hàm đã rà soát, giữ chữ ký hai RPC. Chạy theo quyền người gọi, kiểm tra auth.uid(), giới hạn năm bảng và cột ghi, kiểm tra đồng chủ qua trigger kể cả đường ghi trực tiếp. Ví mới bắt đầu bằng initial_balance. Trigger sổ cập nhật số dư cho các giao dịch trong cùng batch. Ví cũ không bị ghi đè current_balance qua push_data. Chưa có cơ chế xóa mềm từng installment_item, yêu cầu xóa trực tiếp qua sync bị từ chối.
2. [Duyệt inbox](../../supabase/migrations/20261219000200_approve_inbox.sql) khóa dòng và ví, kiểm tra chủ, trạng thái và giá trị. Khi duyệt tạo transaction cùng UUID inbox. Nếu có tiền giữ hộ, tạo thêm transfer từ credit sang jar với UUID ổn định. Cả hai bút toán, số dư và trạng thái inbox cùng commit. Retry giống hệt trả ID đã tạo. Khác giá trị thì báo xung đột. Bản cũ vẫn có thể cập nhật status và transaction_id theo chuyển trạng thái hợp lệ. Bản cũ còn ghi sổ theo nhiều request, cần cập nhật mobile để được bảo đảm nguyên tử.
3. [Chống trùng sau khi lọc thông báo](../../supabase/migrations/20261219000300_safe_notification_dedup.sql) dùng dấu kiểm tra SHA-256 của chủ và nội dung NFC. Hai thông báo khác nhau có cùng tóm tắt vẫn được phân biệt. Đọc đối chiếu các dòng cũ khi cần, giữ cửa sổ 60 giây và ngoại lệ MBBank có ngày giờ. Không viết lại nội dung cũ. Đo thời gian quét inbox lịch sử và thời gian tạo index ở staging. Thông báo giống nhau hoàn toàn vẫn có giới hạn nhận diện của cơ chế cũ.

## Những thay đổi sau rà soát

- **Đồng bộ giữa hai máy.** `mobile_sync_clocks` lưu phiên bản theo tài khoản. `mobile_sync_changes` lưu phiên bản đầu, phiên bản mới nhất và cờ xóa theo từng bản ghi. Cập nhật dữ liệu và tăng phiên bản cùng commit. `pull_mobile_data` đọc cả năm bảng và phiên bản trên cùng một snapshot. Trường `timestamp` là số phiên bản, không dùng để hiển thị giờ. Mốc cũ theo mili giây dẫn đến tải đầy đủ một lần. Khi `push_mobile_data` gặp bản ghi vừa thay đổi, app tải lại và thử gửi lại tối đa hai lần. Sau khi gửi, app tải lại số dư từ sổ.
- **Thùng rác.** Đưa giao dịch vào thùng rác đồng bộ cả ngày xóa do thiết bị ghi và trạng thái có thể khôi phục. Xóa vĩnh viễn gửi ID qua `deleted`. Các dòng đã xóa trước migration giữ cách ẩn cũ. Không tự suy đoán dòng nào còn được khôi phục.
- **Đổi tài khoản.** [Khởi tạo SQLite](../../src/models/index.ts) mở tệp theo UUID trước khi hiển thị màn hình tài chính. [Bước sao chép](../../src/models/accountDatabase.ts) chỉ lấy dữ liệu thuộc chủ, gồm kỳ trả góp qua khoản trả góp, thay đổi chưa gửi và lệnh xóa. Mốc đồng bộ chung được bỏ qua. Nếu sao chép lỗi, SQLite hủy cả lô và lần mở sau có thể thử lại. Tệp cũ được giữ để đối soát, nên cần dự trù dung lượng. Tránh hạ bản ứng dụng khi còn thay đổi chưa gửi trong tệp mới. Đăng xuất chỉ kết thúc phiên trên máy hiện tại. Ứng dụng hủy kênh Realtime của phiên cũ và bỏ kết quả yêu cầu cũ.
- **Số dư.** Sửa ví và điều chỉnh số dư đều tạo một bút toán chênh lệch khi có thay đổi. Nhập số dư sửa theo đồng. Tăng dư nợ thẻ tạo khoản chi, tăng tiền mặt tạo khoản thu. Bút toán này được tính vào báo cáo thu chi. Đối soát thủ công nếu bản cũ chỉ sửa số dư mà chưa có giao dịch tương ứng.
- **Thông báo.** Webhook xét cả tiêu đề nhận tiền, ghi có, biến động số dư có dấu, quảng cáo sau khoản thanh toán và câu báo thất bại sau nội dung chuyển tiền. Nên gửi thêm `title` nếu Phím tắt đọc được tiêu đề. Cùng chủ, ứng dụng và nội dung nhưng khác loại chi hoặc chuyển ví sẽ tạo hai gợi ý. Thay đổi tiêu đề mà vẫn cùng loại được xem là gửi lại trong cửa sổ chống trùng.
- **Inbox.** `inbox_page` lấy 30 dòng mỗi lần cho từng trạng thái, dùng cặp thời điểm và UUID làm mốc. Số đếm bao gồm toàn bộ các trang. Khi máy khác đã xử lý, ứng dụng báo xung đột và tải lại. Số dư thiếu, dữ liệu sai và ví không khả dụng có thông báo riêng.

### Điều kiện triển khai sau khi được duyệt

- Trên staging kiểm tra dữ liệu liên kết sai chủ, trạng thái pending có giao dịch cùng ID, quyền EXECUTE của các hàm và quyền dùng extensions.uuid_generate_v5. Thử cả app cũ và mới với hai tài khoản giả. Đo thời gian khóa bảng khi nạp chỉ mục đồng bộ, dung lượng lưu dấu xóa và thời gian tải đầy đủ lần đầu. Giữ trigger giới hạn email ngoài môi trường thử. Kiểm tra đổi tài khoản ở cả chế độ có mạng và ngoại tuyến trên thiết bị thật.
- Ba migration này đã được chỉnh trong bản nháp chưa triển khai. Nếu môi trường nào đã áp dụng một bản nháp, cần so sánh schema và tạo migration bổ sung cho môi trường đó. Với baseline gốc, áp dụng ba migration theo thứ tự rồi đến 00400 của Phase 1B và 00500 đến 00800 của Phase 1C và 1C.1 trước khi đổi Edge và phát hành app. Nếu chưa có migration chống trùng mới, hai tóm tắt giống nhau có thể bị trigger cũ loại nhầm.
- Chỉ khi cần giữ Shortcut cũ, đặt **BANK_WEBHOOK_USER_ID** bằng UUID của chủ duy nhất và **BANK_WEBHOOK_SECRET** bằng khóa riêng của Shortcut ở môi trường Edge. Mã từng thiết bị hoạt động độc lập với hai biến này. Giữ POST bank-webhook, x-api-key và body cũ. Chủ trong body không trùng cấu hình trả 403. Nếu từng sử dụng khóa mặc định trong mã hoặc chia sẻ khóa, bắt buộc xoay khóa và cập nhật x-api-key. Không dùng cấu hình một chủ để triển khai nhiều người.
- Kiểm tra Shortcut có phụ thuộc vào phản hồi nguyên dòng hay không. Khi tạo gợi ý, webhook trả success, data.id và data.status. Các nhánh còn lại trả ignored, duplicate hoặc pending. Webhook bỏ qua thông báo bảo mật, tiền vào, giao dịch thất bại, bị từ chối, bị hủy và quảng cáo nhận diện được.
- Khi ngân hàng đang xử lý, webhook trả HTTP 200 với `pending: true` và `code: "BANK_PENDING"`. Không tạo mục inbox, không giữ khóa chống trùng và không tự tra cứu lại. Nếu ngân hàng không gửi thông báo hoàn tất riêng qua Shortcut, người dùng cần tự đối soát. Trạng thái `data.status: "pending"` của một mục đã lưu có nghĩa là chờ người dùng duyệt.
- Khi nhận diện rút tiền ATM, webhook gợi ý chuyển ví, để trống hai ví và danh mục. Người dùng chọn hai ví khác nhau trước khi duyệt. Phí rút tiền được thông báo riêng vẫn là khoản chi. Với thông báo chi, webhook tách phần số dư trước khi xác định chiều và số tiền. Nếu gặp dấu phân cách mơ hồ hoặc nhiều số tiền VND trong phần giao dịch, để parsed_amount null để nhập thủ công.
- Chỉ lưu nhãn cố định, số tiền, mã ngân hàng nhận diện được, gợi ý và dấu kiểm tra. Ghi chú tự do, tên merchant ngoài nhãn PLX, số dư, số tài khoản, PAN và mã tham chiếu không còn được sao chép từ thông báo. Dòng cũ vẫn giữ nguyên.
- Mobile mới gọi approve_inbox một lần, gửi số nguyên VND. Không truyền user_id cho RPC. Ví dụ 500 ₫ → 0.500 trong cột NUMERIC → 500 ₫ trên ứng dụng. Không tự sửa dòng cũ từng bị làm tròn. Người dùng cần kiểm tra các gợi ý cũ trước khi duyệt.
- Khi xảy ra sự cố, tạm dừng nhận thông báo, giữ quyền đồng bộ đã siết và dữ liệu đã ghi. Cô lập lỗi bằng ID inbox và đối soát hai ví. Không tự động phát lại một lô request hay phục hồi hàm đồng bộ có quyền quá rộng.

## Kết quả kiểm tra cục bộ

| Kiểm tra | Kết quả |
|---|---|
| [PostgreSQL tạm](../../supabase/tests/run_phase1a.sh), [duyệt](../../supabase/tests/phase1a.sql) và [đồng bộ](../../supabase/tests/phase1a_sync.sql) | Đạt trên PostgreSQL 15 với Auth giả lập. Có dữ liệu trước migration, RLS, hai kết nối đọc và ghi đồng thời, hai lần duyệt cùng ID, xóa offline, khôi phục, xóa vĩnh viễn, số dư, chống trùng và 105 dòng trùng thời điểm. Chưa chạy trên Supabase 17.6. |
| [Deno](../../supabase/functions/bank-webhook/handler_test.ts) | 16 kiểm thử đạt, kiểm tra kiểu, lint và định dạng đạt. Hàm ghi dữ liệu được giả lập. |
| [Jest](../../__tests__) | 40 kiểm thử đạt trên 10 bộ. Có kiểm thử SQL bằng SQLite trong bộ nhớ trên Node 24, WatermelonDB bằng LokiJS, đổi tài khoản giữa lúc đồng bộ và hủy đăng ký Realtime. Chưa chạy SQLite native trên thiết bị. |
| Kiểm tra toàn repo | TypeScript đạt. ESLint còn cảnh báo, không có lỗi. Metro tạo được bản JavaScript thu gọn cho iOS và Android. [App.test.tsx](../../__tests__/App.test.tsx) dùng entry src/App với dịch vụ native và navigation giả lập. |

Trên iOS và Android, thử nâng cấp khi tài khoản A còn thay đổi offline, chuyển sang B rồi mở lại A. Đối soát giao dịch, ví, màn hình tổng quan và thùng rác trên cả hai máy sau khi có mạng. Kiểm tra duyệt đồng thời, bút toán điều chỉnh 1 đồng và Phím tắt với mã cá nhân.

Chạy từ thư mục gốc với Node 24 có `node:sqlite` và PostgreSQL 15 có uuid-ossp trong PATH. Node thiếu `node:sqlite` sẽ bỏ qua hai ca sao chép SQLite. Script SQL tự tạo cụm tạm chỉ nghe Unix socket và xóa cụm sau kiểm tra. Không chạy file fixture vào dự án liên kết.

```sh
bash supabase/tests/run_phase1a.sh
deno test --config supabase/functions/deno.json --no-lock supabase/functions/bank-webhook/handler_test.ts
deno check --config supabase/functions/deno.json --no-lock supabase/functions/bank-webhook/index.ts
deno lint --no-config supabase/functions/bank-webhook
deno fmt --check --single-quote --no-config supabase/functions/bank-webhook
yarn test --runInBand --watchman=false
yarn tsc --noEmit
yarn lint
```
