# Dashboard quản trị

[Kiến trúc](ARCHITECTURE.md) · [API](API_CONTRACTS.md)

Ứng dụng độc lập tại admin/, React + Vite + TypeScript strict, Yarn và lockfile riêng. React Router, Supabase JS, TanStack Query/Table, React Hook Form và Zod. Tailwind, shadcn/ui, Lucide. Chỉ thêm Recharts khi có dữ liệu tổng hợp. Ngôn ngữ mặc định tiếng Việt. Không dùng dependency hoặc session storage của mobile.

## Sitemap và thứ tự triển khai

| Đường dẫn | Công việc |
|---|---|
| /login | Đăng nhập Supabase Auth, xác minh membership. Thiếu quyền hiển thị hướng dẫn liên hệ chủ quản trị. |
| / | Tổng quan, phiên bản hoạt động, số sự kiện, số bút toán, tồn chờ duyệt, lỗi mới, lần publish và cảnh báo. Lọc ngày, bank, version. |
| /banks | Thêm, sửa, tắt, logo, mã, identifiers, số mẫu, trạng thái đăng ký/có mẫu/đã test/đã xác minh và tỷ lệ nhận diện. |
| /templates/:code | Tạo, nhân bản, đổi ưu tiên, điều kiện, exclusions, capture, transforms, test và lịch sử. Mặc định draft, chưa xác minh, tắt tự ghi. |
| /rules | Nhóm tất cả/bất kỳ lồng nhau, field → operator → giá trị theo kiểu, action, ưu tiên, dừng và xem xung đột. Chỉ rule hệ thống. |
| /merchants | Chuẩn hóa alias, so khớp, logo, danh mục mặc định, kiểm tra alias trùng và preview. |
| /categories | Mã hệ thống, nhóm thu/chi, icon, màu, trạng thái. Không sửa danh mục riêng. Chưa bật cây danh mục cá nhân. |
| /playground | Thử draft hoặc bản đã publish, so hai version, hiển thị JSON, trường trích, lỗi và lý do từng bước. |
| /unmatched | Mẫu đã tự nguyện chia sẻ và lọc, nhóm theo dấu vết mẫu, số lần, lý do, trạng thái, tạo draft/test hoặc bỏ qua. |
| /ai | Provider/model được phép, prompt hạn chế, nhiệt độ, timeout, token, ngân sách, điều kiện, lỗi và tiêu thụ ước tính. Giữ tắt đến Phase 5. |
| /versions | Revision, diff JSON, test, mô tả, import qua validation, export đã lọc, publish và rollback thành phiên bản mới. |
| /audit | Người thao tác, đối tượng, thay đổi đã lọc, thời gian, bộ lọc. |
| /admins | Quản lý thành viên cho OWNER. Không cho tự nâng quyền. |

Đi theo luồng sửa mẫu → thử → so sánh → regression → phát hành trước khi hoàn thiện biểu đồ. Desktop có sidebar, breadcrumb, bộ lọc trên URL không chứa nội dung mẫu, bảng dense có phân trang. Trên màn hẹp chuyển sidebar thành drawer và trình sửa hai cột thành hai tab. Mỗi trang có loading, rỗng, lỗi/thử lại, focus bàn phím và sáng/tối. Thao tác nhạy cảm hiện diff và hộp xác nhận. Thông báo kết quả không chứa dữ liệu đầu vào.

## Quyền đề nghị

| Thao tác | VIEWER | EDITOR | ADMIN | OWNER |
|---|---|---|---|---|
| Báo cáo tổng hợp, cấu hình đã phát hành | Xem | Xem | Xem | Xem |
| Playground | Mẫu có sẵn, dry-run | Dry-run | Dry-run | Dry-run |
| Sửa draft, test, merchant, mẫu đã lọc | — | Có | Có | Có |
| Xem audit đã lọc, export, publish, rollback | — | — | Có | Có |
| Cấu hình AI, test AI có phí, công tắc an toàn | — | — | Có | Có |
| Quản lý admin | — | — | — | Có |
| Đọc inbox, giao dịch, rule riêng của người khác | — | — | — | — |

Quyền quản trị độc lập với tài khoản dùng app. Rule cá nhân, mapping ví, mapping category và ghi nhớ merchant được quản lý trên React Native bởi chính chủ. Khi sửa danh mục, mặc định chỉ đổi giao dịch hiện tại. Hai lựa chọn riêng là ghi nhớ merchant hoặc mở trình tạo rule. Không tự học bằng cách quét lịch sử.

## Playground và template builder

Bên trái chọn ngân hàng hoặc tự dò, nguồn, tiêu đề, nội dung giả, template, revision. Bên phải hiển thị capture được đánh dấu, dạng chuẩn hóa, quyết định và lý do, ví dụ “Quy tắc cá nhân PERSONAL_01 chọn Ăn uống. Không gọi AI”. Không hiển thị captured text chưa lọc. Tách rõ “ép chạy template” khỏi kết quả auto detect. Không dùng dữ liệu ví của người khác. Không lưu textarea vào URL, analytics, localStorage hay cache query. Chỉ lưu test đã làm sạch sau khi người dùng chủ động xác nhận. Preview dùng chung core, không có quyền ghi sổ hoặc gọi AI thật. Test AI ở route riêng.

## Quy ước đo

Đếm theo sự kiện duy nhất và theo ngày Asia/Ho_Chi_Minh. Tách tổng request, retry, sự kiện ngân hàng, giao dịch đã duyệt và lượt dry-run. Tỷ lệ parse trên sự kiện tài chính đủ điều kiện, classification trên số đã parse cần danh mục, unmatched trên số cần xét mẫu, AI trên số cần phân loại, duplicate trên lượt tiếp nhận đủ điều kiện. Đếm POSTED theo transaction_id distinct để không đếm đôi transfer. P50/P95 và trung bình thời gian tách theo có/không AI. Nếu mẫu số bằng 0 hiển thị “Chưa có dữ liệu”. Ẩn các nhóm quá nhỏ theo ngưỡng riêng tư được duyệt. Không suy tỷ lệ toàn hệ thống từ 100 mục inbox trên máy.
