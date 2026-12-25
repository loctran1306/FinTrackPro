# Kế hoạch kiểm thử và nghiệm thu

> [Phase 1A · Đồng bộ và duyệt Inbox](PHASE_1A.md) · [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Chưa triển khai lên Supabase.

[Kiến trúc](ARCHITECTURE.md) · [Quay lui](MIGRATION_PLAN.md)

Phase 0 đã kiểm tra tài liệu, phân tích tĩnh và [đối chiếu metadata Supabase chỉ đọc](DATABASE_SCHEMA.md). Danh sách dưới đây là kế hoạch nghiệm thu. Các kiểm thử đã chạy được ghi trong [kết quả Phase 1A](PHASE_1A.md#kết-quả-kiểm-tra-cục-bộ) và [Phase 1B](PHASE_1B.md).

## Bộ dữ liệu chuẩn

Mỗi fixture có mã, nguồn giả lập, thời điểm cố định, input đã lọc, context ví giả, version, expected fields, trạng thái, lý do và số lần ghi cho phép. Có ca dương, ca âm và ca gần giống cho từng template. Tách mẫu giả khỏi mẫu thực đã được đồng ý, làm sạch và kiểm chứng. Không dùng fixture giả để đánh dấu đã xác minh.

| Lớp | Ca bắt buộc | Kết quả cần kiểm chứng |
|---|---|---|
| Parser cũ và contract | MB, Sacombank, PLX, thiếu sender, dấu cộng hotline, income, mã ngân hàng trái title, body bị cắt | Ghi lại khác biệt có chủ đích, giữ phản hồi tương thích đã xác minh. Không gắn ngân hàng chỉ vì một từ khóa yếu. |
| Tiền xử lý | NFC/NFD, tiếng Việt bỏ dấu, dấu âm/dương, che số, xuống dòng, OTP chứa tiền, quảng cáo, declined, pending, độ dài 4096/4097 | Không mất ký hiệu. OTP không tạo dòng, log, fingerprint hay AI. Pending ngân hàng không tạo bút toán. |
| Tiền | 500, 999, 1000, 1500, 100000, 100.000, 100,000 VND, 12.34 USD, 12,34 EUR đúng locale, số dư và phí cạnh tiền, không currency, nhóm sai, tràn miền | 500 → 0.500 → 500 ₫, 1500 → 1.500 → 1.500 ₫. Đúng minor units, không nhầm số dư hoặc số tài khoản. Chưa rõ → review. |
| Thời gian | Cuối tháng VN, năm nhuận, ngày sai, thiếu năm, có offset, gửi lại sau nửa đêm | Đúng ngày khi round trip UTC và app, không dùng giờ nhận giả làm giờ giao dịch. |
| DSL | Named capture, before/after/between, fallback, alias exact/contains, nested group, điều kiện thiếu, stop, trùng ưu tiên, action sai, JSON lạ, regex vượt ngân sách | Kết quả độc lập thứ tự DB. Mâu thuẫn chuyển duyệt. Từ chối regex user, nhánh quá sâu và action tài chính. |
| Quy tắc và ví | Hai user trùng last4, cùng user trùng đuôi, debit liên kết, VISA chưa rõ loại, ví ẩn/xóa, category bị đổi tên hoặc xóa, ghi nhớ merchant | Không chọn ví đầu tiên. User > merchant > system > AI. Chỉ áp dụng mapping đúng chủ, không tự học. |
| Ghi sổ | Mua credit, trả bằng một/hai nguồn, giữ hộ, ATM, tiền gửi, lãi/phí, refund một phần, đảo, transfer nhận trước/gửi trước và transfer nhập tay | Một thay đổi số dư cho một bút toán. Không ghi chi lần hai, không tự bù hoàn tiền hoặc ghép khi thiếu bằng chứng. |
| Đồng thời | 20 request cùng event, mất phản hồi sau commit, cùng ID khác payload, hết lease, cùng reference ở hai ví, hai lần mua y hệt khác ID | Tối đa một inbox chính cho khóa mạnh. Lần cũ không commit sau khi mất lease. Hai lần mua hợp lệ vẫn có thể duyệt riêng. |
| RPC | Duyệt đồng thời với từ chối, restore khi đã ghi, duplicate ID khác số tiền, lỗi giữa insert và update, timeout khi sync | Rollback không đổi ví khi lỗi, replay đúng trả cùng ID, payload khác báo xung đột, không còn inbox treo. |
| DB và mobile | anon, user A/B, JWT hết hạn, FK chéo, pull và push cả 5 bảng, soft delete, thay phiên offline, máy cũ, cài mới | Không đọc/ghi chéo, không mất thay đổi offline. Số dư local và DB khớp sau sync. Không tạo bút toán từ preview. |
| Quyền admin | Bốn vai trò, giả role client, thu hồi phiên giữa lúc publish, hạ OWNER cuối, import sai schema | API và DB đều chặn thao tác trái phép. Không cấp quyền đọc sổ cho admin. |
| Version và cache | Hai publish cùng revision, sửa fixture sau test, rollback, cold start, instance khác TTL, tải sai checksum, nạp chậm, kill switch | Một publish thắng, audit cùng commit, không trộn version, lần tải cũ không thay bản mới. |
| AI giả lập | Tắt, không đồng ý, timeout, quota cạnh tranh, 429, JSON sai, category ngoài danh sách, prompt chứa chỉ thị, circuit breaker | Không gửi raw/PII. Không vượt quota, không nhận ID tùy ý. Review vẫn khả dụng, AI không sửa tiền hoặc ví. |
| Admin UI | Desktop/mobile, bàn phím, sáng/tối, trạng thái rỗng/lỗi, save draft conflict, thử mẫu, diff, publish và rollback | Chạy browser trên môi trường test, đối chiếu network và số bản ghi, kiểm tra focus và xác nhận thao tác. |

## Cách thực hiện ở các phase sau

1. Deno test core với clock, provider, cache và AI giả lập, không có quyền mạng. Deno check và lint đúng phạm vi functions. Chạy bảng fixture cho cả Playground lẫn production với cùng snapshot.
2. PostgreSQL biệt lập có schema chuẩn, pgTAP hoặc kiểm thử tích hợp tương đương với nhiều connection thật. Mô phỏng JWT và quyền DB tương ứng, kiểm tra cả grants mặc định, rollback và job retention. Không dùng service role cho ca cần chứng minh RLS.
3. Mobile dùng Yarn, Jest, TypeScript và ESLint. Chạy `yarn test --runInBand`, `yarn tsc --noEmit`, `yarn lint` sau khi tách phạm vi mobile, admin, Deno. Kiểm thử trên thiết bị với Shortcut thử nghiệm và DB staging chỉ có dữ liệu giả. Đo kết quả sau đồng bộ lại, kể cả số lẻ, bút toán bị xóa mềm và chuyển giữ hộ.
4. Admin có suite, lint, typecheck, build và browser riêng. Đo cold/warm P50/P95, số query, kích thước snapshot, thời gian regex, lỗi theo template và tỷ lệ phải sửa gợi ý. Đặt ngưỡng hiệu năng sau khi có baseline staging.

**Chặn phát hành** nếu còn sai chủ, lộ OTP/PAN, sai tiền/hướng, ghi đôi, lệch số dư, shadow có tác dụng phụ hoặc thiếu khả năng quay lui. Mọi fixture bắt buộc phải đạt, mọi sai khác quan trọng phải được phân loại. Tỷ lệ parse cao không thay thế kiểm tra độ chính xác từng trường. Tự ghi cần quyết định riêng sau khi có dữ liệu kiểm chứng cho từng mẫu.
