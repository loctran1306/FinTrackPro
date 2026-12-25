# Chuyển đổi có kiểm soát

> [Phase 1A · Đồng bộ và duyệt Inbox](PHASE_1A.md) · [Phase 1B · Thiết bị và mã webhook](PHASE_1B.md). Chưa triển khai lên Supabase.

[Kiến trúc](ARCHITECTURE.md) · [Tiêu chí kiểm thử](TESTING.md)

Đây là kế hoạch sau khi duyệt. Ba migration Phase 1A đã được tạo cục bộ. Không chạy reset trên dự án liên kết, không áp lại schema.sql lên hệ thống có dữ liệu.

## 1. Xác định mốc trước khi thay đổi

- Dùng [kết quả đối chiếu ngày 19/12/2026](DATABASE_SCHEMA.md) làm mốc. Trước migration kiểm tra lại thay đổi so với mốc này. Khi dựng staging cần tái tạo hành vi hai trigger trên auth.users bằng danh tính thử nghiệm. Không sao chép email cá nhân từ hàm cũ. Đối chiếu cấu trúc Shortcut và phản hồi mà không thu thông báo thật.
- Repo chỉ có migration chống trùng, schema đã chứa cùng trigger và index. Tạo baseline tái lập được trên DB sandbox sạch từ metadata đã soát, xử lý phụ thuộc auth/extensions và loại thông tin cá nhân khỏi bản dùng thử. Không tạo lại index hoặc trigger đã tồn tại. Ghi riêng chênh lệch môi trường trước khi soạn SQL.
- Khi được duyệt chuyển môi trường, kiểm tra backup và phục hồi ở staging biệt lập. Đối soát số dòng, FK mồ côi, chủ null, liên kết sai chủ, số dư, giao dịch đã tạo nhưng inbox còn pending, tổng theo đơn vị. Chỉ xuất thống kê tổng hợp được phép. Không sửa hàng loạt dữ liệu cũ theo suy đoán parser.

## 2. Cô lập quyền trước khi thêm khả năng quản trị

1. Giữ chữ ký pull_data và push_data. Chặn anon và JWT thiếu chủ, hạn chế EXECUTE, ưu tiên invoker. Lọc theo chủ ở cả nhánh created, updated, deleted với ngoặc đúng quanh các điều kiện thời gian. installment_items lấy chủ qua installments. Push chỉ cho 5 bảng và cột được phép, đối chiếu chủ cũ, chủ mới, ví, category, khoản trả góp, transaction liên quan. Không cho client cập nhật current_balance qua upsert. Kiểm tra quy ước ví mới có số dư ban đầu.
2. Tách kho local, cursor, listener và hàng đợi đồng bộ theo tài khoản. Chặn thao tác đổi phiên khi còn sync chưa hoàn tất. Bảo lưu thay đổi chưa đẩy, không dùng clearAndPullData để chuyển tài khoản. Chỉ gắn dữ liệu local cũ cho một chủ đã xác minh. Khi chưa đủ bằng chứng thì cô lập và hướng dẫn phục hồi. Bỏ log payload.
3. Thiết lập credential riêng, loại bỏ fallback, đặt thời hạn chuyển khóa và giới hạn tần suất. Chặn OTP, PIN, dữ liệu thẻ nhạy cảm và lỗi echo ở đầu vào chung của cả hai parser. Không đưa user mới vào trước khi đạt kiểm thử cô lập.

## 3. Thêm cấu trúc và RPC

- Tách migration nền quyền, dữ liệu cấu hình, event và duyệt thành các đợt có thể kiểm tra độc lập. Mỗi đợt có thời gian chờ khóa hữu hạn. Kiểm tra kích thước trước khi thêm index. Khi cần tạo index đồng thời, tách khỏi transaction theo khả năng công cụ triển khai.
- Tạo bảng và RLS cùng đợt, kiểm soát grants trước khi cho phép API dùng. Thêm cột inbox nullable, revision, kiểm tra đồng chủ. Có thể thêm FK mới dạng NOT VALID rồi kiểm chứng khi đã rà soát dòng cũ. Giữ ID, quan hệ, CHECK và dòng lịch sử. Seed công tắc tắt, draft trống. Chỉ định OWNER đầu tiên bằng quy trình có kiểm soát, không dựa vào email hardcode hoặc người đăng nhập đầu tiên.
- Tạo RPC claim, finalize, approve/reject/restore, publish và rollback. Không cho phép client gán ingest_event_id, sửa trace hoặc tự đặt approved. Trước khi siết quyền ghi trực tiếp phải có bản mobile tương thích. Giữ nguyên luồng đọc cũ.
- Dòng cũ không có ingest_event_id vẫn dùng trigger hiện tại. Dòng mới chỉ bỏ qua trigger cũ khi entrypoint backend được cấp quyền và claim hợp lệ cùng chủ được kiểm tra trong transaction. Không tin cờ trong metadata. Tóm tắt sau lọc có thể giống hệt giữa hai lần mua. Không dùng raw_message đã che làm khóa chống trùng. Khi chuyển tiếp giữa hai đường ghi, tra cứu cả event và inbox cũ trong phạm vi chủ, đánh dấu nghi trùng nếu thiếu bằng chứng. Không ghi kép.

## 4. Vận hành thử

| Chế độ | Bên được ghi | Điều kiện chuyển bước |
|---|---|---|
| Legacy đã gia cố | Adapter cũ duy nhất, có bộ lọc và kiểm tra đơn vị chung | Khóa đã xác minh, dữ liệu an toàn, ca sai tiền bị chặn |
| Shadow | Cùng một writer cũ. Core mới chỉ trả diff theo mã nguyên nhân trong RAM, tổng hợp số đếm đã lọc | Không có tác dụng phụ, giải thích các sai lệch nghiêm trọng bằng fixture |
| Canary theo chủ và mẫu | Một writer do router chọn trước khi parse. Engine mới chỉ tạo pending | Client hỗ trợ review rõ ràng, RPC nguyên tử, chạy thử retry xuyên phiên bản |
| Mở rộng | Engine mới theo từng cohort, AI và auto-post vẫn tắt | Đạt tiêu chí an toàn và số liệu được duyệt riêng cho từng mẫu |

Không thể bảo đảm RPC nguyên tử nếu vẫn cho client cũ ghi trực tiếp cùng một inbox. Nếu chưa có cơ chế phân biệt phiên bản đáng tin, duy trì shadow cho đến khi yêu cầu cập nhật mobile và chuyển toàn bộ thao tác duyệt sang RPC. Không phát hành dòng mới có thông tin thiếu cho client tự điền ví hoặc quy đổi sai. Sau chuyển đổi, thu hẹp quyền trực tiếp bằng policy hoặc trigger bảo vệ dòng do engine quản lý, kể cả đường sync và transaction mang ID inbox. Không chặn giao dịch thủ công hợp lệ.

## 5. Quay lui và đối soát

Khi sai chủ, rò thông tin, sai số tiền hoặc số dư, dừng nhận hoặc tắt nhánh liên quan ngay, tắt AI và auto-post. Khi lỗi chỉ nằm ở cấu hình, phát hành bản mới từ snapshot tốt, kiểm tra min_safe_version, audit và khả năng nạp ở instance lạnh. Khi lỗi ở code, chuyển các request mới về adapter cũ **đã gia cố** nếu còn tương thích. Giữ lớp claim, khóa chống trùng và RPC duyệt. Nếu không an toàn, trả 503 để thử lại. Không chạy hai parser ghi đồng thời, không lặp insert sau timeout không rõ commit. Tra cứu kết quả theo event_id và request_id trước khi thử lại.

Giữ bảng, inbox, phiên bản và lịch sử. So sánh lại tổng số bút toán, liên kết pending/approved, ví nguồn/đích và nợ thẻ. Bút toán sai đã ghi cần quy trình điều chỉnh được duyệt từng trường hợp. Rollback cấu hình không đảo bút toán. Không tự xóa dữ liệu nhạy cảm lịch sử hoặc thay khóa ngoại. Xử lý tồn đọng bằng kế hoạch riêng sau khi xác minh.
