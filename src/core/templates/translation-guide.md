# Hướng dẫn dịch

File này đi kèm mọi lô dịch (`translation_batch`, trường `guide`). AI và người dịch đều theo đúng file này. Sửa trực tiếp bằng trình soạn thảo, hoặc qua tool `translation_guide`. Giữ dưới 12 KiB.

## Quy tắc chung

- Xưng hô theo tuổi, giới tính, quan hệ và mức thân mật giữa hai nhân vật. Tiếng Anh chỉ có "I/you": xác định người nói (trường `source_context`, dạng `Speaker: <tên>`) và người nghe trước khi chọn đại từ.
- Mỗi cặp nhân vật giữ cố định cách xưng hô ở bảng "Xưng hô". Chỉ đổi khi quan hệ đổi trong truyện, và ghi lại thay đổi đó vào bảng.
- Không đoán giới tính hay quan hệ. Chưa rõ thì ghi tên nhân vật vào mục "Chờ người dùng xác nhận" và hỏi người dùng.
- Dịch ý, không dịch sát cấu trúc câu tiếng Anh. Đọc lại thành tiếng: câu phải giống lời người Việt nói.
- Lời dẫn chuyện dùng ngôi thứ ba, giọng trung tính.
- Giữ nguyên tên riêng, trừ khi bảng "Nhân vật" ghi tên dịch.
- Nhãn giao diện (nút, menu) ngắn gọn, không quá dài so với bản gốc.
- Giữ nguyên mọi placeholder, tag, mã điều khiển (`{0}`, `%s`, `[player]`, `\N[1]`, `<b>`…) và các dấu xuống dòng bắt buộc.
- Câu cảm thán, từ đệm, tiếng lóng: chọn cách nói tự nhiên của tiếng Việt, hợp với tính cách nhân vật.

## Nhân vật

| Tên | Giới tính | Tuổi/vai trò | Tính cách, giọng nói | Ghi chú |
|---|---|---|---|---|

## Xưng hô

| Người nói | Người nghe | Gọi người nghe là | Tự xưng là | Ghi chú |
|---|---|---|---|---|

## Giọng văn

(Thể loại, không khí của game, mức trang trọng, cách dịch thuật ngữ chung.)

## Chờ người dùng xác nhận

(Nhân vật chưa rõ giới tính hoặc quan hệ. Thoại của họ chưa được dịch tới khi người dùng trả lời.)

## Ghi chú khác
