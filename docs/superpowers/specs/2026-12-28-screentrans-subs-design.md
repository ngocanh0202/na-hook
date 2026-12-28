# Xuất phụ đề cho ScreenTrans

Issue: [#38](https://github.com/ngocanh0202/na-hook/issues/38). Đã duyệt ngày 2026-12-28, kèm yêu cầu có trong app desktop.

## Mục đích

Người chơi xem được bản dịch mà không sửa file game: ScreenTrans OCR chữ trên màn hình rồi vẽ bản dịch có sẵn đè lên. na-hook chỉ xuất file `screentrans-subtitles` version 1; tải lên và nhập file là việc của ScreenTrans.

## Các cách đã cân nhắc

1. **Module riêng, dùng chung cho CLI, MCP và app** (đã chọn).
2. Thêm định dạng vào `/export`: lẫn với các định dạng dùng để nhập lại; phụ đề đã bỏ markup nên không nhập lại được.
3. Lấy từ `release/patch`: mất các game không vá được, đúng nhóm game cần tính năng này.

## Quyết định

- **Dòng được xuất:** `selectRows` của phần phát hành, nhưng chỉ sai placeholder mới chặn dòng (markup lệch không sao vì sẽ bị bỏ). `--approved-only` chỉ lấy dòng đã duyệt.
- **Làm sạch `en` và `vi` bằng cùng một hàm.** Thẻ `[x]` hoặc `<x>` không có trong danh sách biết trước chỉ bị bỏ khi có `=` hoặc có thẻ đóng: `[Stop.]`, `[it]` là chữ người chơi nhìn thấy.
- **Giá trị lúc chạy viết theo cú pháp riêng của engine** (`[player]` của Ren'Py, `\N[1]` và `\V[1]` của RPG Maker) đổi thành `{player}`, `{N1}`, `{V1}`, vì ScreenTrans chỉ coi dạng `{…}` và `%…` là chỗ trống.
- **Trùng `en` sau khi làm sạch:** bản đã duyệt, rồi bản gặp nhiều nhất, rồi bản đầu tiên.
- **Tên game:** `--title`; NIKKE; `gameTitle` của RPG Maker; `app.info` của Unity; tên thư mục game.
- **Version game:** `--game-version`; `bundleVersion` trong `globalgamemanagers` (Unity, chỉ khi có đúng một ứng viên); version của exe khi engine không phải loại đã biết. Exe của Unity, Unreal, RPG Maker và Ren'Py ghi version engine nên không dùng. Không có thì bỏ trống và cảnh báo.
- **Ghi file:** mặc định `release/<tên game>.screentrans.json`. Không ghi vào thư mục game, không ghi đè file không phải phụ đề ScreenTrans.
- **App:** mục "Xuất phụ đề ScreenTrans" trong menu của project, cho mọi engine; hộp thoại có tên game, version (điền sẵn) và "Chỉ lấy câu đã duyệt". Không cần đồng ý rủi ro vì không đụng tới file game.

## Ngoài phạm vi

Tải lên Hugging Face, nhập lại file phụ đề, ngôn ngữ nguồn khác tiếng Anh.
