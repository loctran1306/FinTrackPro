# Thiết lập và phát hành dự kiến

> [Phase 1A · Đồng bộ và duyệt Inbox](PHASE_1A.md) · [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Chưa triển khai lên Supabase.

[Kiến trúc](ARCHITECTURE.md) · [Kế hoạch chuyển đổi](MIGRATION_PLAN.md) · [Kiểm thử](TESTING.md)

Không có lệnh triển khai nào được thực hiện ở Phase 0. Đường dẫn và cấu hình dưới đây là mục tiêu cho các phase sau.

## Phân tách môi trường

| Nơi dùng | Cấu hình | Lưu ý |
|---|---|---|
| React Native hiện tại | NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, GOOGLE_CLIENT_ID | Chỉ cấu hình công khai. Rà lại GEMINI_API_KEY có tên trong .env gốc, bảo đảm bí mật máy chủ không vào bundle. |
| Edge hiện tại | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BANK_WEBHOOK_SECRET, SUPABASE_ANON_KEY tùy function | Khóa webhook cũ chỉ trong giai đoạn chuyển đổi. Cấm fallback cố định, log header hoặc tái sử dụng service key cho Shortcut. |
| Edge dự kiến | CF_ACCOUNT_ID, CF_AI_TOKEN, bí mật riêng phục vụ dấu kiểm tra credential nếu dùng, danh sách origin admin | Đọc qua Deno.env.get, lưu trong secret store theo môi trường, xoay độc lập. Thiếu cấu hình AI thì tắt AI. |
| Admin Vite dự kiến | VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY | Giá trị build công khai. Không đưa connection string, token AI và service key vào Vite, source map hoặc trình duyệt. |
| Công cụ DB | Quyền metadata chỉ đọc khi phân tích, quyền migration riêng khi được duyệt | Không đưa credential vào tài liệu, file tracked hay log CI. |

## Thiết lập local sau khi có code

1. Dùng Node ≥20 theo package.json, Yarn theo repo và lockfile tương ứng. Mobile chạy `yarn install --frozen-lockfile`, `yarn start` và script nền tảng phù hợp. Không nâng React Native cho tính năng này.
2. Chuẩn bị Supabase CLI, runtime container và Deno. Dựng dự án local **tách biệt** sau khi có baseline chạy được trên DB trống. Chỉ tạo hai chủ giả, ví/danh mục giả và test credentials. Không trỏ thử nghiệm về dự án liên kết. Kiểm tra các import_map trong config.toml cho push-notification và daily-reminder vì chưa thấy hai file deno.json riêng trong danh sách Git. Không sửa các function ngoài phạm vi nếu không có phụ thuộc.
3. Chạy bộ test local trước khi phục vụ riêng bank-webhook và admin-rules. Đặt biến chức năng trong file local được ignore. Kiểm tra endpoint, lựa chọn mode và nguồn dữ liệu trước khi gửi fixture. Không tắt xác thực để vượt lỗi 401.
4. Sau khi tạo admin/, cài bằng Yarn tại chính thư mục đó, dùng script dev, test và build dành riêng. Dùng redirect URL Auth đúng môi trường, không dùng session production cho preview.

## Workers AI ở Phase 5

Gọi trực tiếp bằng POST tới `https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/{MODEL}` với Bearer token từ Edge theo [REST API](https://developers.cloudflare.com/workers-ai/get-started/rest-api/). Host cố định, model lấy từ danh sách cho phép. Không nhận URL do editor nhập. Ứng viên để đánh giá tiếng Việt là `@cf/meta/llama-3.3-70b-instruct-fp8-fast` trong [danh sách JSON Mode](https://developers.cloudflare.com/workers-ai/features/json-mode/). Chưa chọn model production. Cloudflare lưu ý kết quả có thể không tuân schema. Kiểm tra lại endpoint, model, điều khoản dữ liệu và [đơn giá theo model](https://developers.cloudflare.com/workers-ai/platform/pricing/) ở Phase 5 và trước phát hành. Không cố định chi phí hoặc quota trong core.

Chỉ được gọi nếu người dùng đã đồng ý, cờ hệ thống và phiên bản cho phép, không có rule hoặc mapping giải quyết được, không có xung đột, thông tin nghiệp vụ đã đầy đủ và còn ngân sách. Không gọi để đoán ví hoặc loại giao dịch. Chỉ gửi token từ vựng merchant được phép, mã danh mục công khai và ngôn ngữ. Không gửi raw, note, mã cá nhân, thời điểm, số tiền, số dư, số tài khoản/thẻ hoặc mã tham chiếu. Không dựng được payload an toàn thì chuyển duyệt.

Ví dụ kết quả giới hạn làm gợi ý.

```json
{
  "merchantCode": "DEMO_CAFE",
  "categoryCode": "FOOD",
  "subcategoryCode": null,
  "tags": [],
  "recurringCandidate": false
}
```

Từ chối trường lạ và mã ngoài danh sách đã gửi. Kiểm tra lại mapping tại DB. Chỉ gợi ý khi có xác nhận, không ghi sổ dựa trên confidence. Timeout khởi điểm 1.500 ms, một lần gọi cho mỗi lượt xử lý, giới hạn token và tần suất. Giữ chỗ ngân sách trước khi gọi, chốt theo usage trả về và phiên bản bảng giá. Khi timeout chưa rõ mức dùng, giữ phần dự phòng đến khi đối soát. Ghi rõ số neuron ước tính. Mở circuit breaker khi lỗi liên tiếp, thử lại có kiểm soát. Hạn mức và công tắc toàn hệ thống kiểm tra trong DB.

## Phát hành sau phê duyệt

- CI soát secret, lockfile, types, test và build. Staging riêng kích hoạt theo [các bước chuyển đổi](MIGRATION_PLAN.md). Xác minh phục hồi, quyền, sai lệch shadow và vận hành thử trước khi xin duyệt production.
- Supabase theo thứ tự DB tương thích → RPC và Edge dưới cờ tắt → mobile có review và RPC → admin → shadow → canary. Chỉ triển khai các function đã duyệt. Theo dõi lỗi, tỷ lệ review, chênh lệch tiền và độ trễ theo version. Có đường dừng nhận khẩn cấp phía DB.
- Cloudflare Pages dùng root admin/, build `yarn build`, output dist theo [cấu hình Vite trên Pages](https://developers.cloudflare.com/pages/configuration/build-configuration/). Xác minh deep link SPA, Auth callback, HTTPS, CORS, CSP và cơ chế đăng xuất khi bị thu hồi role. Preview chỉ dùng staging. Không cấp preview quyền quản trị production.
- Lưu vết phiên bản app, commit Edge, migration và version snapshot. Quay lui frontend về bản build trước còn tương thích. Với Edge và dữ liệu theo [quy trình quay lui](MIGRATION_PLAN.md). Phân biệt rollback cấu hình, rollback code và sửa bút toán.
