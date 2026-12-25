# Rules Engine và quy tắc quyết định

[Kiến trúc](ARCHITECTURE.md) · [API](API_CONTRACTS.md) · [Kiểm thử](TESTING.md)

## Ranh giới trách nhiệm

Core TypeScript strict, không import Supabase, React Native, biến môi trường hay đồng hồ hệ thống. Mỗi lần chạy cố định snapshot, thời điểm, múi giờ, danh sách mapping và revision rule cá nhân. Tách I/O bằng RulesProvider, RulesCache, AIProvider và kho sự kiện. Các thao tác chuẩn hóa, phát hiện, trích xuất, chọn ví, phân loại, kiểm tra trùng và tạo trace là hàm thuần. Chỉ thêm interface riêng khi thực sự có nhiều cách triển khai. Mỗi bước trả outcome, code, evidenceCodes, changedFields và durationMs do coordinator đo. Không lưu giá trị field trong trace.

## Pipeline đề nghị

| Bước | Kết quả và xử lý sai lệch |
|---|---|
| 1. Xác thực | Credential → principal, user_id, scope. AUTH_INVALID hoặc OWNER_MISMATCH kết thúc trước mọi ghi cá nhân. |
| 2. Kiểm tra đầu vào | Giới hạn byte khi đọc, kiểu và độ dài, NFC và bộ chặn bí mật tối thiểu ngay trong RAM. INVALID_INPUT hoặc SENSITIVE_IGNORED. OTP dừng trước cả digest, trace và AI. |
| 3. Idempotency | Claim event_id nếu có. Trả kết quả cũ khi đã xong, RETRY_LATER khi đang xử lý, EVENT_CONFLICT khi khác nội dung. Chưa có khóa mạnh thì cấp processing_id riêng. |
| 4. Tiền xử lý | Giữ bản gốc trong RAM, NFC, CRLF về LF, trim, co khoảng trắng theo dòng. Tạo upper, lower, bỏ dấu kể cả đ/Đ riêng. Bảo toàn dấu tiền, masking và phân cách. INVALID_TEXT khi rỗng. |
| 5. Ngân hàng | Đối chiếu bank_code gợi ý, source, title, body với identifiers đã bật. BANK_UNKNOWN hoặc BANK_CONFLICT khi thiếu hoặc trái nhau. |
| 6. Loại thông báo | Chặn lại OTP, khuyến mãi, thất bại, từ chối. Tách pending, hoàn và đảo trước dấu cộng. BANK_PENDING chờ quyết toán, không duyệt như giao dịch thành công. |
| 7. Template | Lọc theo bank, loại, điều kiện và exclusions, xếp ưu tiên. NO_TEMPLATE hoặc AMBIGUOUS_TEMPLATE chuyển kiểm tra. |
| 8. Trích xuất | Chỉ lấy capture khai báo. FIELD_MISSING hoặc FIELD_CONFLICT khi thiếu hoặc mâu thuẫn. |
| 9. Chuẩn hóa | Money, currency, thời gian và direction độc lập. AMOUNT_AMBIGUOUS, FX_UNSETTLED, TIME_UNKNOWN chặn tự ghi. |
| 10. Ví/thẻ | Giới hạn ứng viên theo chủ, ngân hàng, loại, mapping đã xác nhận và dữ kiện. ACCOUNT_UNMAPPED hoặc ACCOUNT_AMBIGUOUS. |
| 11. Nghiệp vụ | Phân biệt loại nghiệp vụ với chiều. TYPE_UNKNOWN khi chỉ thấy chuyển khoản mà không rõ mục đích. |
| 12. Nội bộ | Đối chiếu cả hai chân với ví và giao dịch đã có. PAIR_CANDIDATE khi chưa đủ chứng cứ. |
| 13. Merchant | Giữ merchant_raw riêng trong RAM, chuẩn hóa tên bằng aliases. MERCHANT_AMBIGUOUS không tự gán. |
| 14. Rule cá nhân | Ưu tiên quyết định chủ động. USER_RULE_CONFLICT giữ cờ cần duyệt. |
| 15. Mapping merchant | Điền trường còn thiếu theo merchant đã xác định và mã danh mục hệ thống. CATEGORY_UNMAPPED nếu chưa ánh xạ. |
| 16. Rule hệ thống | Chỉ bổ sung khi còn thiếu, SYSTEM_RULE_CONFLICT yêu cầu duyệt. |
| 17. AI | Chỉ gợi ý khi không có kết quả phù hợp và đủ điều kiện. AI_DISABLED, AI_TIMEOUT, AI_INVALID, AI_BUDGET chuyển duyệt. |
| 18. Kiểm tra cuối | Kiểm tra owner, ví khác nhau nếu transfer, trạng thái ví, loại, tiền dương, ngày, danh mục, trường bắt buộc và cờ duyệt. VALIDATION_FAILED không ghi sổ. |
| 19. Chống trùng nghiệp vụ | Dùng reference đủ mạnh hoặc so fingerprint. DUPLICATE liên kết sự kiện chính, POSSIBLE_DUPLICATE cần xác minh. |
| 20. Lưu | RPC khóa và kiểm tra lại claim, version an toàn, trùng và quyền. Ghi inbox pending hoặc liên kết với bút toán đã có. POST_FAILED rollback toàn bộ đơn vị ghi. |
| 21. Trace | Ghi trace tối thiểu cùng commit kết quả. TRACE_WRITE_FAILED trong transaction làm hủy commit, lỗi telemetry bên ngoài không được tạo thêm bút toán. |

Trạng thái event đi từ RECEIVED sang PARSED và CLASSIFIED trong bộ nhớ, kết thúc PENDING_REVIEW, POSSIBLE_DUPLICATE, DUPLICATE, IGNORED hoặc FAILED. Đến khi duyệt mới thành POSTED, từ chối thành REJECTED, khôi phục quay về PENDING_REVIEW. Bước không chạy mang outcome SKIPPED kèm lý do. Guard dừng sớm trước bước 3 chỉ tăng bộ đếm tổng hợp an toàn. Trường hợp chưa rõ nhưng có khả năng là giao dịch chỉ tạo bản tóm tắt cho chủ xem, không gửi toàn bộ nội dung vào luồng unmatched.

## Ví dụ cấu hình

Các mã DEMO và dữ liệu dưới đây là giả lập để mô tả hợp đồng. Không đưa vào production. Đây là phần config của draft, không chứa user, secret hay thông tin tài chính cá nhân.

```json
{
  "schemaVersion": 1,
  "settings": {"maxChars": 4096, "timezone": "Asia/Ho_Chi_Minh", "maxDepth": 4, "maxConditions": 32},
  "ai": {"enabled": false, "provider": "workers_ai", "timeoutMs": 1500},
  "banks": [
    {"code": "DEMO", "name": "Ngân hàng thử nghiệm", "enabled": true, "verification": "UNVERIFIED"}
  ],
  "identifiers": [
    {"bank": "DEMO", "field": "sender_app", "op": "equals", "value": "DEMO_APP", "priority": 100}
  ],
  "templates": [
    {
      "code": "DEMO_DEBIT_V1",
      "version": 1,
      "bank": "DEMO",
      "name": "Ghi nợ giả lập",
      "description": "Mẫu chỉ dùng cho kiểm thử",
      "notificationType": "ACCOUNT_DEBIT",
      "defaultTransactionType": "UNKNOWN",
      "priority": 100,
      "status": "DRAFT",
      "verification": "UNVERIFIED",
      "autoPost": false,
      "match": {"all": [{"field": "body", "op": "starts_with", "value": "DEMO OUT "}]},
      "exclude": {"any": [{"field": "upper", "op": "contains", "value": "FAILED"}]},
      "fields": [
        {
          "field": "amount", "type": "money", "required": true,
          "sources": [
            {"method": "regex", "pattern": "^DEMO OUT -(?P<sum>[0-9.,]+) VND[|]", "group": "sum", "priority": 100}
          ],
          "transforms": [{"op": "parse_amount", "currency": "VND", "grouping": ","}],
          "validate": {"minMinor": "1"}
        },
        {"field": "currency", "type": "string", "required": true, "sources": [{"method": "static", "value": "VND"}]},
        {"field": "direction", "type": "string", "required": true, "sources": [{"method": "static", "value": "OUT"}]},
        {"field": "merchant_raw", "type": "string", "required": false, "sources": [{"method": "between", "left": "|SHOP=", "right": "|"}], "transforms": [{"op": "trim"}]}
      ],
      "testCases": ["DEMO_01"]
    }
  ],
  "systemCategories": [{"code": "FOOD", "kind": "expense", "name": "Ăn uống", "enabled": true}],
  "merchants": [{"code": "DEMO_CAFE", "name": "Quán mẫu", "priority": 50}],
  "aliases": [{"merchant": "DEMO_CAFE", "op": "equals", "value": "CAFE DEMO", "priority": 50}],
  "systemRules": [
    {
      "code": "FOOD_01", "version": 1, "scope": "SYSTEM", "source": "ADMIN",
      "enabled": true, "priority": 80, "stopProcessing": true,
      "conditions": {"all": [
        {"field": "direction", "op": "equals", "value": "OUT"},
        {"any": [
          {"field": "merchant_code", "op": "equals", "value": "DEMO_CAFE"},
          {"field": "merchant_normalized", "op": "starts_with", "value": "Quán mẫu"}
        ]}
      ]},
      "actions": [{"op": "set_category", "code": "FOOD"}]
    }
  ]
}
```

Ví dụ rule cá nhân lưu ngoài snapshot. Server gán scope, source, owner và revision. Mã FOOD phải được ánh xạ vào danh mục của chính người dùng.

```json
{
  "code": "PERSONAL_01",
  "scope": "USER",
  "source": "MANUAL",
  "version": 1,
  "priority": 90,
  "enabled": true,
  "conditions": {"all": [
    {"field": "merchant_code", "op": "equals", "value": "DEMO_CAFE"},
    {"field": "amount", "op": "gt", "value": {"minor": "200000", "currency": "VND"}}
  ]},
  "actions": [{"op": "set_category", "code": "FOOD"}, {"op": "mark_for_review"}],
  "stopProcessing": true
}
```

Fixture DEMO_01 trong draft dùng sender_app DEMO_APP và chuỗi `DEMO OUT -100,000 VND|SHOP=CAFE DEMO|`. Kỳ vọng amountMinor "100000", direction OUT, merchant DEMO_CAFE, rule FOOD_01 khi không có rule cá nhân. Dù gợi ý danh mục hợp lệ, vẫn cần duyệt do thiếu ví, thời gian và loại. Snapshot production loại bỏ template draft.

### Hợp đồng DSL và giới hạn

- Schema đóng, từ chối khóa lạ, tham chiếu thiếu, mã trùng, sai kiểu, nhóm rỗng, chu trình alias/fallback và phiên bản không hỗ trợ. Chọn danh sách field theo từng giai đoạn. ALL/AND được chuẩn về all, ANY/OR về any. Phủ định với field thiếu trả false trừ is_empty. Chuỗi hỗ trợ equals, not_equals, contains, not_contains, starts_with, ends_with, regex, in, not_in, is_empty, is_not_empty. Số và thời gian thêm gt/gte/lt/lte/between bao gồm hai biên. Không so chéo tiền tệ.
- Field được phép gồm bank_code, amount, currency, direction, account_number_masked, account_last4, card_last4, card_network, card_type, merchant_raw, merchant_normalized, description, balance, transaction_at, reference_id, counterparty_name, counterparty_bank, counterparty_account_masked, original_amount, original_currency, exchange_rate và fee. Trích xuất không đồng nghĩa được lưu. Không cho default đoán tiền, ví, thời gian, hướng hoặc loại thẻ.
- sources là chuỗi fallback ưu tiên giảm dần gồm regex named group, between, before, after, static, mapping. Chỉ thử tiếp khi thiếu, không che lỗi định dạng bằng fallback rộng hơn. Transform có kiểu rõ ràng gồm trim, uppercase, lowercase, remove_accents, normalize_spaces, parse_amount, parse_date, normalize_currency, extract_last4, replace literal, map_value, absolute_value sau khi ghi nhận dấu.
- Giới hạn khởi điểm cho mỗi rule là 4 tầng, 32 điều kiện, 8 action. Mỗi request tối đa 4096 ký tự mặc định, 128 lần regex, 2000 phép so và 8 transform/field. Vượt ngân sách dừng an toàn với LIMIT_EXCEEDED. Chỉ admin cấu hình regex qua bộ máy tương thích [RE2](https://github.com/google/re2), tối đa 256 ký tự, không lookaround, backreference hoặc cờ tự do. Thử compatibility Deno, named capture và Unicode ở Phase 2. Nếu chưa đạt thì khóa regex động, dùng phương thức literal. Không fallback sang RegExp tùy ý, eval hay JavaScript từ DB.
- Chọn priority cao trước, mã ổn định để sắp kết quả đồng hạng. Cùng hạng và khác kết quả thì review, kể cả khi một rule có stop. Trùng kết quả thì gộp bằng chứng. Alias cùng hạng ưu tiên exact, contains rồi regex. Không cho rule thấp ghi đè field đã chốt. Sau mỗi nhóm, stop chỉ dừng phân loại cấp thấp hơn. Cờ review không thể gỡ và luôn chạy validation, dedup.
- Action cho phép set_category, set_merchant theo mã hợp lệ, set_note đã lọc, mark_for_review, stop_processing. set_subcategory, add_tag, remove_tag, mark_recurring_candidate chỉ là gợi ý trong details_private khi client hỗ trợ. Từ chối action chưa hỗ trợ khi publish. Không có action đổi amount, account, currency, direction, user_id, loại bút toán hay quyền tự ghi.

## Khi nào một mẫu được phép hoạt động

| Trạng thái hỗ trợ | Bằng chứng |
|---|---|
| Đã đăng ký | Có bank_code duy nhất và identifiers được kiểm tra. |
| Có mẫu | Có ít nhất một template hợp lệ. Mẫu draft chỉ chạy trong Playground. |
| Đã kiểm thử | Bộ ca dương, âm, xung đột, tiền và thời gian đạt trên đúng revision. |
| Đã xác minh | Người có quyền xác nhận từng mẫu từ thông báo thực được phép sử dụng và đã làm sạch. Lưu người xác minh, thời điểm và mã bộ test. |

Dashboard tính trạng thái theo từng loại thông báo. Xác minh một mẫu ghi nợ không xác minh toàn bộ ngân hàng. Thay đổi điều kiện, cách trích hoặc chuẩn hóa sẽ đặt lại xác minh cho mẫu bị ảnh hưởng. Giai đoạn đầu chỉ cho mẫu đã phát hành, đang bật và đã xác minh tạo gợi ý trong luồng thật. Chưa đủ điều kiện thì chỉ chạy thử hoặc so sánh ở shadow.

Nếu sau này được duyệt, tự ghi còn đòi hỏi cả cờ hệ thống, template và sự chấp thuận của người dùng, mapping duy nhất, đủ thông tin quyết toán, không xung đột, không nghi trùng, không phụ thuộc AI và một RPC ghi nguyên tử. Khi chưa có nơi lưu chấp thuận riêng thì mặc định từ chối tự ghi.

## Tiền, ví và đối soát

- Dùng chuỗi chữ số biểu diễn minor units, xử lý bằng số nguyên chính xác. VND có 0 chữ số lẻ. Chấp nhận 100,000 hoặc 100.000 khi đúng nhóm ba theo locale được khai báo và 100000 khi không nhóm. Tách dấu trước số, gắn với nhãn giao dịch, không dùng số đầu tiên. USD 12.34 thành "1234" cent khi format xác định. Không tự suy tỷ giá. Số dư, phí và hạn mức là các field khác.
- Giao diện hiện tính theo nghìn VND. Adapter ghi NUMERIC bằng phép chia chính xác 1000 tại DB. 500 → 0.500, 1500 → 1.500, 100000 → 100. Chỉ bật số lẻ sau khi xác minh nhập/sửa, WatermelonDB, tổng và sync khứ hồi. Trong thời gian chờ giữ số gốc chính xác trong details_private, chặn duyệt sai đơn vị. Ngoại tệ chỉ ghi phần VND đã quyết toán xác định rõ.
- Ngày giờ theo format template, mặc định Asia/Ho_Chi_Minh, chuyển UTC timestamptz. Thiếu năm hoặc ngày mơ hồ thì tách received_at khỏi transaction_at và yêu cầu xác nhận. Không lấy giờ nhận thay cho giờ ngân hàng khi tạo fingerprint mạnh.
- Lọc đúng user, bank, instrument_type, network nếu có, ví hoạt động chưa xóa và mapping xác nhận. Xét last4 chỉ là tín hiệu bổ sung. Ví dụ VISA che số kết thúc 2354 chưa cho biết credit hay debit. Đuôi trùng cần thêm định danh đã xác nhận hoặc chọn lại. Debit liên kết ví thanh toán. Chỉ lưu đuôi và dấu kiểm tra định danh được phép, tuyệt đối không lưu PAN, OTP, PIN hay CVV.

| Nghiệp vụ | Cách thể hiện trong sổ hiện tại |
|---|---|
| Mua hàng debit/credit, phí xác định | expense trên ví tương ứng. Phí đã nằm trong tổng không cộng lại. Nếu phải tách nhiều bút toán thì duyệt riêng. |
| Thu nhập xác nhận, lãi | income khi thực nhận, expense khi trả lãi. Dấu cộng chưa đủ khẳng định income. |
| Chuyển nội bộ, trả dư nợ | Một transfer với hai ví, ví nhận là credit khi trả thẻ. Nếu nhiều nguồn trả, đối chiếu các giao dịch từ CreditPayment, không sinh thêm expense. |
| Rút ATM, nộp tiền | transfer nếu đã xác nhận ví tiền mặt và tài khoản đối ứng cùng chủ, nếu thiếu thì chờ duyệt. |
| Hoàn tiền, reversal | Liên kết transaction gốc, kiểm tra số còn có thể hoàn, tiền tệ và cùng chủ. Chờ chính sách bút toán điều chỉnh và báo cáo, không tự đổi thành income hay sửa/xóa giao dịch cũ. |
| Chuyển khoản ngoài, chưa rõ, pending ngân hàng | Giữ riêng direction IN/OUT/UNKNOWN, chưa gán type sổ. Yêu cầu bằng chứng quyết toán hoặc người dùng xác minh. |

**Ba quan hệ cần phân biệt**

1. Retry dùng ID ổn định do nguồn gửi lại, tách namespace theo chủ và nguồn. Claim có lease và số attempt làm fencing token. Hết lease được tiếp quản bằng cập nhật có điều kiện. Lần cũ không được commit. Không có ID thì không cam kết nhận diện tuyệt đối.
2. Hai thông báo cùng giao dịch có thể đồng nhất bằng reference đã kiểm chứng trong đúng phạm vi. So lại amount, hướng, currency và loại. Nếu khác thì review. Fingerprint gồm chủ, ngân hàng, ví, số tiền, tiền tệ, hướng, thời điểm, merchant và reference nếu có. Chỉ dùng tìm ứng viên, kể cả trùng văn bản trong 60 giây. Không xóa hoặc tự gộp bằng dấu vết yếu.
3. Hai chân chuyển là hai sự kiện có hướng ngược. Tìm cả hai thứ tự đến, ví khác nhau cùng chủ, cùng tiền và currency, thời gian gần theo template, có đối ứng hoặc tham chiếu xác nhận. Khoảng thời gian chỉ thu hẹp truy vấn. Tìm cả transfer nhập tay đã đồng bộ. Khi chưa đủ chứng cứ hoặc nhiều ứng viên thì hiển thị chọn cặp. Khi xác nhận, khóa theo ID, kiểm tra trạng thái hai bên, tạo tối đa một transfer rồi liên kết cả hai inbox. Nếu một phía đã ghi expense hoặc income thì chuyển đối soát, không tự sửa. Phiên bản đầu chỉ gợi ý cặp.

## Phiên bản và cache

Draft có revision. Validate → đóng băng nội dung và bộ fixture → regression bằng chính core → tạo checksum trên JSON chuẩn hóa → publish với expectedRevision, expectedActiveVersion và digest kết quả do server lập. Trong một transaction, kiểm tra vai trò, khóa singleton, đối chiếu lại revision và digest, cấp version, insert snapshot bất biến, đổi con trỏ và ghi audit. Xung đột trả 409. Không tin test do browser khai. Rollback sao chép payload cũ đã kiểm tra tương thích thành phiên bản mới, ví dụ v12 quay về nội dung v11 thì tạo v13. Không quay lui giao dịch đã ghi.

Snapshot có schemaVersion, engineVersion, mã ngân hàng, mẫu đã xuất bản, cấu hình trích, merchant, category codes, rule hệ thống, settings, tùy chọn AI không bí mật, checksum, test manifest, publisher, mô tả và thời điểm. Không chứa fixture riêng tư, token, user rules hay mapping theo người. Trace lưu snapshot_id, engine_version, mã rule và revision cá nhân để giải thích, không hứa tái hiện dữ liệu đã xóa.

Mỗi isolate kiểm tra con trỏ sau tối đa 60 giây. Cache nguyên snapshot theo version + checksum. TTL 10 phút cho rule, 1 giờ cho chỉ mục bank, 5 phút cho cấu hình AI là thời gian giữ dẫn xuất cùng version. Cùng một lần nạp đang chạy được chia sẻ theo version. Xác thực trước khi thay tham chiếu, chặn lần nạp cũ ghi đè bản mới. Request đang chạy giữ một phiên bản. User rules được đọc đúng chủ từng request.

Cold start lỗi không có bản an toàn thì trả lỗi retry. Nếu còn bản tốt trong 10 phút và DB xác nhận phiên bản được phép, chỉ cho tạo gợi ý cần duyệt. Đọc lại cờ khẩn cấp và min_safe_version khi claim, trước gọi AI và khi commit, không chờ TTL. Khi không xác minh được, dừng thao tác liên quan. Không tự chuyển sang parser cũ sau khi đã ghi hoặc khi thiếu xác thực.
