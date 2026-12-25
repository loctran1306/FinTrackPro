# Phase 1C · Ổn định đồng bộ và phiên đăng nhập

**Trạng thái cục bộ.** Đã kiểm thử với dữ liệu giả. Chưa triển khai lên Supabase hoặc phát hành mobile. Phần nhận diện, mapping và chống trùng dựa trên nội dung giữ nguyên cho Phase 2.

## Hành vi sau thay đổi

| Tình huống | Kết quả |
|---|---|
| Hai máy cùng sửa ví từ 100.000đ thành 120.000đ | Chỉ ghi một bút toán 20.000đ. Máy thứ hai nhận lại số dư 120.000đ và xóa bút toán tạm. |
| Máy khác thay đổi số dư trong lúc offline | Kiểm tra phiên bản và đối chiếu số dư khi giữ khóa ví. Nếu số dư đã khác cả giá trị dự kiến và mục tiêu, bỏ điều chỉnh đã cũ và báo kiểm tra lại. Giao dịch thường trong lô vẫn được ghi. |
| Khôi phục offline trước nâng cấp | Lần tải đầu bảo toàn dòng của đúng chủ đang chờ gửi thay đổi xóa thành khôi phục. Chỉ áp dụng cho dòng bị ẩn từ thời điểm chuyển đổi dữ liệu cũ. Lệnh xóa vĩnh viễn phát sinh sau đó được giữ. Lỗi đối chiếu sẽ dừng lượt đồng bộ trước khi cập nhật mốc tải. |
| Tắt đồng bộ | Chặn duyệt chi, thu và chuyển ví trước RPC. Nếu đã duyệt thành công rồi mất kết nối khi cập nhật SQLite, ứng dụng báo đã duyệt và cần đồng bộ lại. Đổi tài khoản đưa công tắc về mặc định bật. |
| Đăng nhập và đổi tài khoản trên Android | Mỗi token FCM chỉ có một chủ. Token đổi thì đăng ký lại. Khi đăng xuất, app thử ghi lịch sử lần cuối và gắn token cũ vào phiên, chờ tối đa 3 giây. Xóa phiên Auth sẽ gỡ token còn thuộc phiên đó. Vẫn giữ lịch sử và mã webhook. |
| Đăng ký thiết bị gặp lỗi | Với lỗi tạm thời khi có kết nối, app thử lại sau 3, 6, 12, 24, 48 giây rồi mỗi 60 giây đến khi thành công hoặc kết thúc phiên. Có mạng trở lại hoặc mở lại ứng dụng sẽ đăng ký lại theo phiên hiện tại. IP chỉ lấy từ Auth. Điền IP còn thiếu nếu Auth cung cấp về sau, giữ nguyên IP đầu tiên đã ghi. |

### Đồng bộ số dư

[WatermelonDB v3](../../src/models/migrations.ts) bổ sung cột tùy chọn `adjustment_target_vnd` trên giao dịch. Giao dịch điều chỉnh tạo offline có UUID riêng được dùng lại khi thử gửi lại. Sửa số tiền, loại hoặc ví của bút toán đang chờ gửi sẽ chuyển nó thành giao dịch thông thường.

[Migration 00500](../../supabase/migrations/20261219000500_reconcile_mobile_sync.sql) xử lý lô có điều chỉnh trong cùng một giao dịch PostgreSQL. Server ghi các giao dịch thường trước, đối chiếu tổng chênh lệch chưa ghi theo từng ví với số dư cuối lô. Cách này giữ cả khoản chi phát sinh sau khi điều chỉnh. Một UUID bị bỏ qua chỉ còn dấu xóa trong nhật ký đồng bộ. Bút toán hợp lệ vẫn tham gia báo cáo thu chi. Bản cũ chỉ sửa số dư mà thiếu bút toán cần đối soát riêng.

### Phase 1C.1 · Đối soát khi hai máy sửa cùng ví

[Migration 00700](../../supabase/migrations/20261219000700_wallet_conflicts.sql) khóa ví theo thứ tự ID, kiểm tra cả hai đầu chuyển khoản và chặn giao dịch đang hiệu lực tham chiếu ví đã xóa. RPC mobile xử lý yêu cầu xóa ví sau các thay đổi giao dịch cùng lô. Nếu còn giao dịch, server giữ ví và phát lại phiên bản ví để máy đã xóa cục bộ tải về. Ghi trực tiếp hoặc qua RPC cũ có thể bị từ chối khi vi phạm điều kiện này.

Khi ví đã bị xóa ở máy khác, server lưu bản nháp theo tài khoản và UUID giao dịch trong `mobile_sync_conflicts`. Các dòng hợp lệ khác tiếp tục đồng bộ. Giao dịch đã ghi trước đó giữ nguyên cho tới khi người dùng xác nhận. Cảnh báo được gửi kèm mốc đồng bộ để có thể nhận lại sau khi mất phản hồi. Số dư đích đã đạt trên máy khác không tạo cảnh báo.

Mở **Cá nhân → Cần đối soát** khi có mạng và bật đồng bộ. Màn hình tải 50 mục cũ nhất, tải lại sau mỗi thao tác. Chọn ví đang hoạt động rồi lưu giao dịch, chọn hai ví khác nhau nếu chuyển khoản, hoặc xác nhận bỏ bản nháp. RPC kiểm tra phiên bản để tránh ghi đè lần sửa mới hơn. Điều chỉnh số dư bị bỏ qua chỉ cho phép xác nhận đã xem. Kiểm tra ví rồi thực hiện lại điều chỉnh nếu cần. Mục đối soát được giữ trên server đến khi xử lý, không tự tạo bút toán. Dữ liệu sai lệch có từ trước migration cần đối soát riêng.

### Lịch sử và thông báo đẩy

[Migration 00600](../../supabase/migrations/20261219000600_device_push_sessions.sql) xóa liên kết của token rỗng hoặc trùng từ trước. Các máy đó cần mở ứng dụng và đăng ký lại trước khi nhận nhắc nhở. RPC dành cho daily-reminder lọc phiên mới đã hết hạn, đã đăng xuất hoặc đã bị thu hồi. Token Android cũ chưa gắn phiên vẫn được giữ nếu duy nhất. Cần theo dõi nhóm này trong thời gian chuyển phiên bản.

[Migration 00800](../../supabase/migrations/20261219000800_push_logout.sql) thêm khóa ngoại từ `devices.push_session_id` đến `auth.sessions.id`. Khi Auth xóa phiên, trigger trên bảng thiết bị dọn token của phiên đó. Nếu đăng xuất thất bại và phiên vẫn hợp lệ, app có thể đăng ký lại FCM. Mã lỗi quyền `42501` và dữ liệu không hợp lệ `22023` dừng vòng thử lại. Vẫn cần kiểm tra nhóm token cũ chưa gắn phiên nếu bước chuẩn bị đăng xuất mất kết nối.

Trường hợp Auth thiếu IP thì hiển thị chưa có IP. IP bổ sung sau lần làm mới token có thể là IP mới hơn thời điểm đăng nhập. Nếu thiết bị chưa đăng ký thành công lần nào trước khi phiên kết thúc thì không thể hồi dựng tên máy và IP cũ từ mobile. Không ghi IP do client gửi.

## Thứ tự triển khai trên staging

1. Xác định lịch sử migration và sao lưu trước khi nâng cấp. [Baseline 20261122000000](../../supabase/migrations/20261122000000_fintrack_baseline.sql) đứng trước migration tháng 11 đã có trong repo. Trên Supabase mới, chạy lần lượt toàn bộ chuỗi trong thư mục migrations. Cần có Auth, các role chuẩn và quyền tạo extension, trigger Auth, thêm bảng vào publication Realtime. Đăng ký mới mặc định đóng đến khi cấu hình `app.allowed_email` cho kết nối Auth của môi trường mới.
2. Với database đã có schema cũ, baseline sẽ thoát khi thấy `public.transaction_inbox`. Kiểm tra đủ các bảng, hàm, trigger và lịch sử đã áp dụng của tháng 11 trước khi xử lý migration có timestamp cũ. Không chạy lại migration chống trùng đã áp dụng. Không nạp thêm schema.sql vào môi trường đã có dữ liệu. Baseline giữ nguyên cấu hình email và trigger hiện hành.
3. Áp dụng các migration còn thiếu từ 00100 đến 00800 theo thứ tự. Nếu có bản nháp đã chạy, đối chiếu schema và tạo phần thay đổi bổ sung trước. Kiểm tra quyền đọc và tạo khóa ngoại đến auth.sessions, thời gian tạo chỉ mục và số lượng token bị trùng. Cập nhật daily-reminder sau 00800, rồi Edge bank-webhook theo [Phase 1B](PHASE_1B.md) và mobile v3. Tránh hạ phiên bản SQLite khi máy còn giao dịch chưa gửi.
4. Kiểm tra trên hai điện thoại thật với hai tài khoản thử. Thử sửa cùng số dư, thanh toán trong lúc máy kia offline, khôi phục trước khi nâng cấp, đổi tài khoản Android, đổi mạng rồi đăng nhập lại, thu hồi phiên và kiểm tra nhận push. Thử xóa ví trên một máy trong khi máy kia chi offline, đổi ví cho bản nháp, ngắt kết nối ngay sau khi gửi điều chỉnh và thử đăng xuất thất bại. Đối soát sổ, số dư, báo cáo và lịch sử đăng nhập trước khi mở rộng.

## Kiểm thử

Chạy từ thư mục gốc bằng Node 24, Deno và PostgreSQL 15 có uuid-ossp. [Bộ SQL](../../supabase/tests/run_phase1a.sh) tạo cụm tạm chỉ dùng Unix socket, dùng Auth giả lập và chạy lại cùng bộ kiểm thử trên hai database. Một database mô phỏng nâng cấp, database còn lại bắt đầu bằng schema public trống.

```sh
bash supabase/tests/run_phase1a.sh
yarn test --runInBand --watchman=false --no-cache
yarn tsc --noEmit --pretty false
yarn lint
deno test --config supabase/functions/deno.json --no-lock supabase/functions/bank-webhook/handler_test.ts
deno check --config supabase/functions/deno.json --no-lock supabase/functions/{bank-webhook,daily-reminder}/index.ts
deno lint --no-config supabase/functions/{bank-webhook,daily-reminder}
deno fmt --check --single-quote --no-config supabase/functions/{bank-webhook,daily-reminder}
```

Kết quả cục bộ gồm hai đường kiểm thử PostgreSQL đạt, 40 kiểm thử Jest và 16 kiểm thử Deno đạt. TypeScript, kiểm tra kiểu Edge và đóng gói JavaScript Metro cho iOS và Android đạt. ESLint còn 76 cảnh báo. Chưa kiểm thử Auth thật, Firebase thật, SQLite native hoặc thiết bị thật.
