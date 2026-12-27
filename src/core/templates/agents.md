# Hướng dẫn cho AI dịch game

Đây là một project na-hook: dịch chữ trong game sang tiếng Việt. Mọi AI (Codex, Claude Code, Gemini CLI, Cursor…) làm theo cùng file này để người sau tiếp tục được việc của người trước.

## Trước khi dịch

1. Đọc mục **Tiến độ và bàn giao** ở cuối file.
2. Gọi `project_status`. Chưa có tool na-hook: chạy `na-hook setup --agent <tên agent>` rồi mở phiên mới. PowerShell chặn `na-hook.ps1` thì gõ `na-hook.cmd`.
3. Đọc `translation-guide.md` (nhân vật, xưng hô, giọng văn, thuật ngữ). Bảng còn trống thì điền từ bằng chứng trong lời thoại, và hỏi người dùng chỗ chưa rõ.
4. Mỗi lúc chỉ một AI ghi vào project.

## Vòng dịch

1. `translation_batch {source, limit: 40}` lấy một lô. Lọc hẹp theo bảng hoặc cảnh; `locator` kết thúc bằng `*` lấy mọi dòng có cùng tiền tố, `only: "all"` cho thấy cả câu đã dịch quanh đó.
2. Đọc cả lô như một đoạn hội thoại, xác định ai nói với ai, rồi mới dịch.
3. `translation_apply {entries: [{id, value, expected_value, expected_source_text_hash}], revision}` với `revision` của chính lô đó. Câu bị `rejected`: sửa rồi gửi lại riêng câu đó. Revision cũ: lấy lại lô.
4. Dùng `next_cursor` để sang lô kế; sau khi ghi, lấy lô mới từ đầu vì câu đã dịch không còn trong danh sách.
5. Hết một cảnh hoặc một nhóm: `validate_translations`, cập nhật xưng hô mới vào `translation-guide.md` (tool `translation_guide`), rồi cập nhật mục bàn giao.

## Chất lượng

- Dịch ý, câu nghe như người Việt nói. Không dịch từng chữ, không bỏ sót ý, không thêm ý.
- Xưng hô nhất quán theo cặp nhân vật. Không đoán người nói, giới tính hay quan hệ. Câu dịch được mà không cần đại từ thì cứ dịch; câu cần đại từ mà chưa rõ thì để trống, ghi nhân vật vào "Chờ người dùng xác nhận" của `translation-guide.md` và hỏi.
- Cùng một câu tiếng Anh có thể phải dịch khác nhau tùy cảnh ("Okay.", "What?", "You…"). **Không** điền hàng loạt câu thoại bằng từ điển hay chép bản dịch của câu giống hệt. Chỉ nhãn giao diện và mẫu cố định ("Stage 1-2") mới được làm vậy.
- Giữ nguyên thẻ, biến, mã điều khiển và xuống dòng: `{0}`, `%s`, `<color=…>`, `\N[1]`, `[player]`.
- Nút và menu: ngắn, cùng một từ cho cùng một chức năng. Bị cảnh báo dài hơn bản gốc nhiều thì rút gọn.
- Dòng chỉ có dấu câu hoặc ký hiệu không cần điền; để trống thì game tự hiện bản gốc. Đừng tính chúng vào tiến độ.
- Không chắc nghĩa: để trống và ghi vào mục bàn giao, tốt hơn là dịch bừa.

## Không được làm

- Không sửa trực tiếp `translations.json` hay `translations.json.parts/`, không ghi bằng script riêng. Chỉ ghi qua tool na-hook.
- Không cài vào game, không gỡ, không đóng gói, không phát hành nếu người dùng chưa yêu cầu rõ. Thư mục game chỉ để đọc.
- Không tự đánh dấu đã duyệt. Duyệt là việc của người (`translation_editor`).
- Không cài phần mềm hay bật dịch máy khi chưa hỏi. Bản dịch máy chỉ là bản nháp: `translation_batch {only: "machine_drafts"}` để sửa lại.
- Không nói "đã xong" hay "hiện đúng trong game" khi chưa có ai nhìn thấy trong game.

## Bàn giao

Trước khi dừng, sửa mục **Tiến độ và bàn giao**: ngày, AI nào, đã dịch phần nào (bảng, cảnh, số câu), phần nào là bản nháp, câu còn vướng, bước kế tiếp. Ghi ngắn, xóa thông tin đã cũ.
