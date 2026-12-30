# Dịch project nằm trên máy khác

Trạng thái: đã duyệt ngày 2026-12-30.

Ký hiệu: **[Chốt]** là điều chủ dự án đã quyết. **[Đề xuất]** là lựa chọn của người viết, sửa được khi duyệt.

"Máy chủ" là máy đang giữ project. "Máy khách" là máy kết nối vào để dịch.

## 1. Mục đích

App na-hook ở máy khách mở project trên máy chủ như một thư mục có sẵn trên máy mình rồi dịch bình thường **[Chốt]**. Dữ liệu chỉ nằm ở máy chủ, không phải chép file qua lại.

**Đạt khi:** với project NIKKE thật, máy khách không có game và không có project vẫn thêm được project từ xa, thấy tiến độ, dịch và duyệt được câu trong trang sửa, và AI trên máy khách dịch được một lượt câu. Mọi thay đổi có ngay trong `translations.json` của máy chủ. Phải thử được cả qua Wi-Fi và qua Cloudflare.

### Trong phạm vi
- Kết nối cùng Wi-Fi/LAN, qua Cloudflare hoặc qua ngrok **[Chốt]**.
- App desktop ở cả hai phía **[Chốt]**, kèm lệnh CLI tương đương **[Đề xuất]**.
- AI trên máy khách dịch qua tool MCP của na-hook, dùng tài khoản AI của máy khách **[Đề xuất, đã nêu khi chọn cách làm]**.

### Ngoài phạm vi
- Hiện project thành ổ đĩa trong Explorer, xem hoặc tải file của project.
- Từ máy khách: trích xuất, cài vào game, đóng gói, đăng web, Frida, dịch máy Hy-MT. Những việc này làm ở máy chủ.
- Dịch khi mất mạng, tài khoản và phân quyền từng người, tự bật chia sẻ cùng Windows.
- Vào dịch bằng trình duyệt mà không cài app.

### Không được xảy ra
- Mất hoặc âm thầm ghi đè bản dịch khi hai máy cùng sửa.
- Máy khách đọc file, chạy lệnh hoặc chạm vào project khác trên máy chủ.
- Chia sẻ tự bật, hoặc vẫn chạy sau khi chủ máy đã tắt.
- Cài `cloudflared` khi chủ máy chưa đồng ý.

## 2. Các cách đã cân nhắc

1. **App nối app** (đã chọn **[Chốt]**). Máy khách gửi yêu cầu, máy chủ tự đọc và ghi. Khoá ghi vẫn đúng và chạy được qua cả ba kiểu mạng. Đổi lại không có ổ đĩa thật trong Explorer.
2. Ổ đĩa mạng Windows. Có ổ thật, nhưng khoá ghi hiện nhận biết chủ khoá bằng số tiến trình trên cùng máy, nên máy khác có thể xoá khoá đang dùng. Project cũng đòi thư mục game đúng đường dẫn. Không đi qua đường hầm HTTP.
3. Chép về rồi đồng bộ. Dịch được khi mất mạng, nhưng phải gộp hai bản lệch nhau.

## 3. Người dùng thấy gì

### Máy chủ

Menu `⋯` của project có thêm **Chia sẻ cho máy khác**:

```
┌ Chia sẻ NIKKE ─────────────────────────────┐
│ (•) Cùng Wi-Fi                             │
│ ( ) Qua Internet bằng Cloudflare           │
│ ( ) Địa chỉ khác (ngrok…)                  │
│                         [Hủy] [Bật chia sẻ]│
└────────────────────────────────────────────┘
            ↓
│ Mã kết nối: nahook1-…            [Sao chép]│
│ Ai có mã này đều sửa được bản dịch.        │
│ Đang kết nối: Máy của Lan                  │
│                 [Đổi mã] [Ngừng chia sẻ]   │
```

- Thẻ project hiện "Đang chia sẻ" và số máy đang kết nối (máy có yêu cầu trong 6 phút gần nhất).
- **Cloudflare:** chưa có `cloudflared` thì app hỏi rồi mới cài bằng `winget`. Máy không có `winget` thì app đưa link tải.
- **Địa chỉ khác:** app hiện sẵn lệnh `ngrok http <cổng>`. Chủ máy tự chạy lệnh rồi dán địa chỉ `https://…` nhận được.
- Lần đầu dùng Wi-Fi, Windows có thể hỏi quyền tường lửa. App nhắc chọn mạng riêng (Private).
- Đóng app là ngừng chia sẻ. Đang có máy kết nối thì app hỏi lại trước khi đóng.

### Máy khách

Trang Project có nút **Thêm từ máy khác**: dán mã kết nối và nhập tên của mình (điền sẵn tên máy).

```
NIKKE                              12.340 / 45.000
Từ máy: PC-HUY · Đã kết nối
[Mở bản dịch] [Giao cho AI] [⋯]
```

- **Mở bản dịch** mở trang sửa quen thuộc trên trình duyệt của máy khách. Tìm, sửa, duyệt và ghi chú đều như thường. Tên người duyệt lấy từ tên đã nhập.
- **Giao cho AI** chép câu lệnh để AI mở đúng project từ xa.
- Menu `⋯` chỉ có Đổi mã kết nối, Đổi tên của tôi và Bỏ khỏi danh sách.
- Mất kết nối thì thẻ báo rõ lý do và có nút Thử lại. Câu đang gõ vẫn nằm trong ô; lưu không được thì báo lỗi, không báo đã lưu.

### Mã kết nối

- Một dòng duy nhất chứa địa chỉ, mã project và khoá bí mật, nên chỉ phải dán một lần **[Đề xuất]**.
- Khoá được giữ qua các lần bật cho tới khi bấm **Đổi mã** **[Đề xuất]**. Nhờ vậy, với Wi-Fi hoặc ngrok có địa chỉ cố định, máy khách chỉ cần thêm project một lần, giống ổ đĩa. Bản nháp trước từng nói mã đổi mỗi lần bật.
- Địa chỉ Cloudflare đổi mỗi lần bật nên phải gửi mã mới. Dán mã mới thì app cập nhật thẻ cũ, không tạo thẻ trùng.

## 4. Cách hoạt động

```
Máy khách                                  Máy chủ
Trang sửa (127.0.0.1) ─┐                   ┌─ đọc/ghi project như hiện nay
AI → MCP na-hook ──────┼─ yêu cầu mã hoá ──┤
App (tiến độ) ─────────┘                   └─ chỉ các việc trong danh sách
```

### Các việc máy chủ nhận

| Việc | Dùng lại |
|---|---|
| Chào hỏi: phiên bản giao thức, tên project, tên máy | mới |
| Tiến độ | `projectProgress`, nhớ kết quả theo `progressStamp` |
| Lấy câu | `batchProjectTranslations` |
| Ghi bản dịch, thuật ngữ, duyệt | `applyProjectTranslations` |
| Đọc và sửa hướng dẫn dịch | `translation-guide.js` |
| Kiểm tra bản dịch | `TranslateModule.validate` |

- Việc ngoài danh sách bị từ chối. Tham số chỉ được nhận theo tên đã khai báo; `file` và mọi đường dẫn đều bị từ chối. Kết quả không chứa đường dẫn trên máy chủ.
- Mỗi lần chia sẻ chỉ mở đúng một project. Chia sẻ nhiều project thì mỗi project có cổng và khoá riêng.
- Khoá ghi đang bận thì máy chủ thử lại tối đa 5 giây rồi mới báo bận.
- Xung đột dùng cơ chế `revision` và `expected_value` có sẵn. Máy khách không tự gửi lại lệnh ghi khi mất phản hồi: báo chưa rõ đã lưu hay chưa và mời tải lại.
- Mỗi thay đổi từ máy khách được ghi vào `remote-edits.jsonl` trong thư mục project: thời gian, tên, mã câu, giá trị cũ và mới **[Đề xuất]**. Chủ máy dùng file này để xem ai sửa gì và lấy lại câu cũ. File không được đưa vào bộ cài hay trang web.

### Bảo mật

- Toàn bộ nội dung được mã hoá và xác thực giữa hai app bằng AES-256-GCM, khoá dẫn xuất từ khoá bí mật 128 bit trong mã kết nối. Người cùng Wi-Fi, Cloudflare và ngrok không đọc được nội dung; khoá không bao giờ được gửi đi. Chỉ dùng `node:crypto`.
- Phải chặn được việc sửa gói tin, gửi lại gói tin cũ và tráo phản hồi giữa các yêu cầu. Không dựa vào đồng hồ hai máy khớp nhau.
- Khoá 128 bit không dò được nên không cần khoá tạm theo số lần sai. Yêu cầu không xác thực được bị từ chối như nhau, không cho biết lý do.
- Giới hạn 1 MiB mỗi yêu cầu, có giới hạn thời gian và số kết nối cùng lúc.
- Chế độ Wi-Fi nghe trên các địa chỉ LAN. Cloudflare và ngrok thì chỉ nghe trên `127.0.0.1`.
- Trang sửa trên máy chủ giữ nguyên, chỉ mở được từ chính máy đó.
- Khoá lưu trong `~/.na-hook/` ở cả hai máy và không ghi vào log. Tên do máy khách tự khai, chỉ để tham khảo.

### Phía máy chủ
- Mỗi chia sẻ chạy trong một tiến trình con của app-server. Tiến trình này giữ cả `cloudflared` và tắt nó khi ngừng, khi app đóng hoặc khi mất liên lạc với app.
- Cổng được chọn một lần cho mỗi project rồi nhớ lại, để địa chỉ Wi-Fi và lệnh ngrok không đổi. Cổng bận thì báo, không tự đổi.
- Mã kết nối kiểu Wi-Fi chứa mọi địa chỉ LAN của máy; máy khách thử lần lượt.
- `cloudflared` không chạy được đường hầm nhanh khi trong thư mục `.cloudflared` có `config.yaml`. Gặp trường hợp này thì báo rõ, không sửa file đó.

### Phía máy khách
- Danh sách project từ xa lưu ở `~/.na-hook/remotes.json`, tách khỏi `projects.json` để bản na-hook cũ vẫn đọc được danh sách cũ.
- Trang sửa chạy trên máy khách, phần đọc và ghi dữ liệu thay bằng lời gọi sang máy chủ.
- Tiến độ được lấy khi mở app, sau khi sửa, khi bấm làm mới, và nhiều nhất 5 phút một lần. Gói ngrok miễn phí có giới hạn số lượt gọi mỗi tháng.
- Khi đi qua ngrok, gửi kèm header bỏ qua trang cảnh báo của gói miễn phí.

### AI trên máy khách
- `project_list` liệt kê cả project từ xa, với `project_dir` dạng `remote:<mã>`. `project_init {project_dir}` mở nó và trả về hướng dẫn dịch cùng nội dung `AGENTS.md` (chỉ đọc, từ 0.21.1), vì AI không mở được file trên máy chủ. Trước khi dừng, AI đưa người dùng ghi chú để thêm vào mục bàn giao ở máy chủ.
- Dùng được: `project_list`, `project_init`, `project_status`, `translation_batch`, `translation_apply`, `translation_guide`, `validate_translations`, `translation_editor`.
- Tool khác trả lỗi nói rõ việc đó phải làm ở máy chủ. AI vẫn không được tự duyệt câu.

### Lệnh CLI **[Đề xuất]**
```
na-hook share [--cloudflare | --address <https://…>]   chạy tới khi bấm Ctrl+C
na-hook share --new-code
na-hook remote add <mã kết nối> [--name <tên>]
na-hook remote list | remove <mã>
```

## 5. Khi có lỗi

| Tình huống | Người dùng thấy |
|---|---|
| Máy chủ tắt hoặc đã ngừng chia sẻ | "Không kết nối được. Máy kia có thể đã tắt hoặc ngừng chia sẻ." |
| Mã đã đổi | "Mã kết nối không còn đúng. Xin mã mới." |
| Khác phiên bản giao thức | Nói rõ máy nào cần cập nhật |
| Hai người sửa một câu | Báo xung đột như trang sửa hiện nay |
| `cloudflared` không lên trong 30 giây | Báo lỗi kèm chi tiết, chia sẻ không được bật |
| Cloudflare nhận kết nối nhưng 2 phút chưa công bố địa chỉ | Báo thử lại sau hoặc dùng ngrok, không đưa mã (thêm ngày 2026-12-30 sau khi thử thật) |
| Project thiếu thư mục game | Không chia sẻ được, như khi mở bình thường |

## 6. Kiểm thử

- Tự động, trong một máy: mã hoá, gói tin bị sửa hoặc gửi lại, khoá sai, việc ngoài danh sách, tham số đường dẫn, yêu cầu quá lớn.
- Tự động: hai máy khách và máy chủ cùng ghi; khoá ghi đang bận; ngắt giữa chừng; đổi mã; ngừng chia sẻ là hết kết nối.
- Tự động: MCP với project từ xa, gồm tool bị từ chối; trang sửa nối với máy chủ giả; `cloudflared` giả không lên được hoặc phải bị tắt theo.
- Test C# cho hai màn hình mới; test hiện có phải vẫn đạt.
- Bằng tay, hai máy thật với project NIKKE: Wi-Fi, Cloudflare và ngrok.

## 7. Để người làm tự quyết

Tên file và module, dạng mã hoá của mã kết nối, cách chống gửi lại gói tin, câu chữ cụ thể trong app, cách lấy giá trị cũ cho `remote-edits.jsonl`.

Thứ tự gợi ý: kết nối và CLI, rồi trang sửa và MCP từ xa, rồi app desktop, cuối cùng là Cloudflare. Mỗi bước dùng và thử được riêng.
