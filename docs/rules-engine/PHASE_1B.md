# Phase 1B · Thiết bị đăng nhập và khóa webhook cá nhân

Bản cục bộ nối tiếp [Phase 1A](PHASE_1A.md). Chưa đổi hệ thống đang chạy, chưa mở đăng ký và chưa thêm Rules Engine.

## Sử dụng

1. Đăng nhập FinTrackPro trên iOS hoặc Android. Vào **Cá nhân → Thiết bị & webhook**. Máy hiện tại nằm đầu danh sách. Mỗi máy hiển thị tối đa năm lần đăng nhập gần nhất, gồm thời điểm và IP khi có.
2. Sao chép URL webhook trước khi tạo mã. Chọn **Tạo mã webhook** trên máy hiện tại. Sao chép ngay trong hộp thoại. Mã đầy đủ chỉ hiện lần đầu và bị ẩn khi rời ứng dụng. Thao tác sao chép đặt mã vào clipboard của hệ điều hành.
3. Trong Phím tắt, giữ POST và JSON, đặt header `x-api-key` bằng mã vừa tạo. Gửi `raw_message` dạng văn bản, nên kèm `sender_app` và `title`. Có thể bỏ `user_id`. Nếu gửi kèm, UUID phải khớp chủ của mã.
4. Nếu quên mã, mất thiết bị hoặc không nhận được kết quả tạo, tải lại danh sách. Chọn **Xóa mã webhook** và kiểm tra đúng tên máy cùng tiền tố mã trước khi xác nhận. Có thể thu hồi từ máy khác cùng tài khoản. Muốn kết nối lại, tạo mã mới trên chính máy đó rồi cập nhật Phím tắt. Xóa mã giữ nguyên thiết bị, các lần đăng nhập và giao dịch đã ghi.

## Dữ liệu và quyền

[Migration](../../supabase/migrations/20261219000400_device_webhooks.sql) mở rộng `public.devices`. Khóa duy nhất hiện có là cặp `user_id, device_id`. Giữ token FCM đã có khi đăng ký thông tin máy, cho phép NULL trên máy chưa bật thông báo. App lưu tên thiết bị do hệ điều hành cung cấp, model, nền tảng, phiên bản hệ điều hành và ứng dụng, cùng thời điểm kết nối. Khi không có tên, app dùng model.

- `register_login_device` kiểm tra chủ qua `auth.uid()` và đối chiếu phiên với [session_id của Supabase Auth](https://supabase.com/docs/guides/auth/sessions). `device_logins` giữ một dòng cho mỗi phiên đã đăng ký. Thời gian lấy từ `auth.sessions.created_at`, IP từ [trường ip của phiên](https://github.com/supabase/auth/blob/master/internal/models/sessions.go) tại lần đăng ký thành công đầu tiên. Thiếu IP thì để NULL. Không nhận IP từ mobile.
- Đăng nhập lại tạo phiên mới nên lưu cả IP cũ lẫn mới. Đổi Wi-Fi, làm mới token hoặc mở lại cùng phiên không tạo thêm lượt đăng nhập. Phiên cũ được đăng ký lần đầu sau nâng cấp có thể có IP của lần làm mới gần nhất. Từ [Phase 1C](PHASE_1C.md), app thử lại với thời gian chờ tăng dần tới 60 giây khi còn kết nối, khi có mạng trở lại, khi mở danh sách và trước đăng xuất. Nếu phiên kết thúc trước khi đăng ký thành công thì không có bản ghi. Không hồi dựng dữ liệu đăng nhập đã mất.
- `webhook_credentials` tham chiếu cặp user và thiết bị, lưu tên lúc cấp, hash SHA-256, tiền tố, ngày tạo, lần dùng gần nhất, hạn dùng, trạng thái, ngày thu hồi và bộ đếm. Mặc định không đặt ngày hết hạn. Hết hạn vẫn cần xác nhận xóa trước khi tạo mã mới. Chỉ mục duy nhất có điều kiện chặn cả hai lượt tạo đồng thời. Thu hồi bằng UUID cụ thể và `p_confirm=true`. Xác nhận cũ không thể thu hồi nhầm mã mới.
- Chỉ phiên đăng nhập đã liên kết với máy được tạo mã cho máy đó. `list_login_devices` trả dữ liệu của tài khoản đang đăng nhập, không trả hash, token FCM, mã đầy đủ hay ID phiên. Lịch sử được giữ sau đăng xuất, xóa cùng tài khoản qua khóa ngoại. Chưa áp dụng thời hạn tự xóa lịch sử.
- Edge băm mã trước khi gọi `consume_webhook_credential` bằng service role. Giới hạn 60 yêu cầu mỗi mã trong cửa sổ một phút, tính cả thông báo bị bỏ qua. Khóa sai, hết hạn hoặc đã thu hồi trả 401. Sai chủ trả 403. Vượt giới hạn trả 429. Trigger kiểm tra lại quyền lúc ghi inbox nếu có `webhook_credential_id`. Mã webhook chỉ dùng để gửi gợi ý giao dịch.
- Giới hạn một mã áp dụng theo tài khoản và mã thiết bị của `react-native-device-info`. Đây là ID do app báo về, có thể thay đổi hoặc trùng khi khôi phục máy. Người có bản sao mã có thể gửi từ máy khác cho đến khi mã bị thu hồi. Đăng xuất ứng dụng vẫn giữ mã Phím tắt.

## Kiểm thử và triển khai

Chạy từ gốc dự án với PostgreSQL 15 có uuid-ossp trong PATH. Script tự tạo cụm tạm, giả lập Auth và chạy cả hai giai đoạn.

```sh
bash supabase/tests/run_phase1a.sh
deno test --config supabase/functions/deno.json --no-lock supabase/functions/bank-webhook/handler_test.ts
deno check --config supabase/functions/deno.json --no-lock supabase/functions/bank-webhook/index.ts
deno lint --no-config supabase/functions/bank-webhook
yarn test --runInBand --watchman=false __tests__/DeviceWebhook.test.ts __tests__/LoginDevices.test.tsx __tests__/InboxApproval.test.ts __tests__/WatermelonSync.test.ts
```

[Kiểm thử SQL cho thiết bị](../../supabase/tests/phase1b.sql) đã đạt. Xem [kết quả toàn dự án](PHASE_1A.md#kết-quả-kiểm-tra-cục-bộ) cho Jest, TypeScript và Deno.

1. Trên staging kiểm tra quyền đọc `auth.sessions` của chủ RPC, các cột id, user_id, created_at, ip, not_after và claim session_id. Áp dụng ba migration Phase 1A rồi migration 20261219000400 và các migration 00500 đến 00800 của Phase 1C và 1C.1 trước khi cập nhật Edge và phát hành app. Không chạy fixture vào database thật.
2. Mã cá nhân hoạt động độc lập với hai biến cũ. Chỉ giữ cặp BANK_WEBHOOK_SECRET và BANK_WEBHOOK_USER_ID để chuyển tiếp một Shortcut cũ có chủ đã xác minh. Mã cũ bắt buộc có user_id, không xuất hiện trong danh sách mã thiết bị, không bị thu hồi khi xóa mã cá nhân. Gỡ cặp biến sau khi chuyển đổi. Không đưa bí mật server vào app.
3. Kiểm thử trên hai máy thật, hai tài khoản thử, đăng nhập lại qua mạng khác, từ chối quyền thông báo, khởi động offline, gửi thông báo giả và thu hồi từ xa. Kiểm tra mã cũ ngừng hoạt động và đối chiếu Inbox theo chủ. Thử lại với bản Android cũ dùng upsert FCM.
4. Trước khi mở rộng đăng ký cần xác minh tệp SQLite riêng trên thiết bị thật, hoàn thiện thông báo quyền riêng tư và chính sách lưu IP, giới hạn yêu cầu ở gateway trước khi xác thực. Giữ nguyên trigger giới hạn email trong phạm vi thay đổi này.
