# App desktop cho na-hook (MAUI Blazor Hybrid)

Trạng thái: đã duyệt ngày 2026-12-27. Cùng ngày, chủ dự án yêu cầu thêm phần đóng gói bản dịch (mục 6.4) và chọn thư mục game NIKKE có kiểm tra (mục 6.5). Tên tạm: **na-hook Studio**.

Ký hiệu: **[Chốt]** là điều chủ dự án đã quyết. **[Đề xuất]** là lựa chọn của người viết, sửa được khi duyệt.

## 1. Vì sao làm

na-hook hiện chỉ dùng qua dòng lệnh, `na-hook ui` trong terminal, trang sửa trên trình duyệt và AI qua MCP. Người mới phải cài Node, gõ lệnh và tự sửa file cấu hình của từng AI. App gom bốn việc vào một cửa sổ:

- quản lý project dịch **[Chốt]**
- quản lý bản dịch **[Chốt]**
- quản lý kết nối MCP tới các AI có sẵn trên máy **[Chốt]**
- đóng gói bản dịch thành file cài cho người chơi **[Chốt]**

App phát hành cho người khác dùng, với NIKKE và nhiều game khác **[Chốt]**.

**Thành công nghĩa là:** một người chưa cài Node, chưa từng dùng na-hook, chỉ tải một file cài là tạo được project từ thư mục game, nối được Claude hoặc Codex, để AI dịch rồi tự đọc và sửa lại, không phải mở terminal. Riêng Ren'Py, Unity, NIKKE và Unreal có thể cần cài thêm công cụ; app phải chỉ rõ cách làm (mục 6.3).

## 2. Phạm vi

### Có trong bản đầu
- Project: danh sách, tiến độ, tạo mới, thêm có sẵn, bỏ khỏi danh sách, mở thư mục, lấy chữ từ game.
- Bản dịch: xem, lọc, tìm, sửa, duyệt, xử lý xung đột, sửa hướng dẫn dịch.
- Kết nối AI: phát hiện, kết nối, ngắt, kiểm tra 8 AI mà na-hook đã hỗ trợ.
- Đóng gói bản dịch thành một file `.exe` cho người chơi.
- Bộ cài một file cho chính app, báo có bản mới.

### Không có trong bản đầu [Đề xuất]
- Cài bản dịch vào game. Với NIKKE việc này có rủi ro khóa tài khoản, vẫn làm bằng lệnh có xác nhận riêng.
- Đóng gói bằng DLL proxy tự chọn, đổi biểu tượng hay phông chữ khi đóng gói, tự đăng bản Việt hóa lên mạng. Vẫn làm bằng AI hoặc dòng lệnh.
- Dịch máy trong app, gọi thẳng API của AI, chat với AI trong app.
- Sửa bảng thuật ngữ (glossary) riêng. Thuật ngữ vẫn ghi được trong hướng dẫn dịch.
- OCR và theo dõi khi đang chơi. Trang sửa trên trình duyệt vẫn giữ chức năng này; app có nút mở trang đó.
- macOS, Linux, Windows ARM.
- Quản lý MCP server khác ngoài na-hook.

### Điều không được xảy ra
- Mất câu dịch, hoặc ghi đè câu mà AI vừa sửa.
- Làm hỏng cấu hình AI của người dùng, hoặc đụng vào mục không phải của na-hook.
- Có hai bộ quy tắc dịch, một ở C# và một ở na-hook.
- Ghi bất cứ thứ gì vào thư mục game.

## 3. Các hướng đã xét

| Hướng | Được | Mất |
|---|---|---|
| MAUI thuần (XAML) | Điều khiển đúng kiểu Windows | Không có sẵn bảng dữ liệu; màn Bản dịch tốn công nhất |
| **MAUI Blazor Hybrid [Chốt]** | App cửa sổ thật; bảng dài, tô màu thẻ và so sánh câu làm dễ bằng HTML | Cần WebView2 |
| Vỏ MAUI bọc trang sửa hiện có | Nhanh nhất | Giao diện chắp vá, khó thêm tính năng |

Viết lại na-hook bằng C# bị loại: phải giữ hai bộ quy tắc đọc ghi cùng khớp nhau, sai lệch là hỏng dữ liệu dịch.

## 4. Cấu trúc

```
┌──────────────── na-hook Studio (MAUI, .NET 10) ───────────────┐
│  Màn hình Razor  →  NaHookClient (C#)                         │
└──────────────────────────┬────────────────────────────────────┘
                 stdin/stdout, mỗi dòng một JSON
┌──────────────────────────┴────────────────────────────────────┐
│  node na-hook app-server   (tiến trình con, sống cùng app)    │
│    project-registry · project-translation · translation-guide │
│    agent-setup · kho câu trong bộ nhớ                          │
│        └─ việc nặng (lấy chữ, đóng gói, cài gói): tiến trình riêng│
└────────────────────────────────────────────────────────────────┘
AI  →  node + na-hook MCP  →  cùng thư mục project (khóa ghi sẵn có)
```

- **App không tự đọc hay ghi file project và file cấu hình AI.** Mọi thứ đi qua na-hook. C# chỉ lo giao diện, hộp thoại chọn thư mục, tiến trình con và cập nhật.
- **Nói chuyện qua stdin/stdout, không mở cổng mạng [Đề xuất].** Không cần mã phiên, không bị tường lửa hỏi, và na-hook tự thoát khi app đóng vì stdin kết thúc. Trang sửa cũ vẫn dùng HTTP như hiện nay.
- App và AI là hai tiến trình khác nhau, cùng ghi một project. An toàn nhờ khóa project và `expected_value` từng câu mà na-hook đã có.

### 4.1. Vị trí mã nguồn [Đề xuất]
- `app/`: solution .NET, cùng repo. Không vào gói npm (trường `files` chỉ lấy `bin`, `src`); phải loại `app/` khỏi `na-hook.zip` trong workflow phát hành.
- `src/app/`: phần Node của lệnh mới `na-hook app-server`.
- App và na-hook dùng chung một số phiên bản và một tag phát hành.

### 4.2. Giao thức
Yêu cầu `{id, method, params}`; trả lời `{id, result}` hoặc `{id, error:{code, message, details}}`; thông báo không có `id`: `{event, data}`. UTF-8, mỗi thông điệp một dòng.

- Việc đầu tiên là `hello`, trả về phiên bản giao thức và phiên bản na-hook. Lệch phiên bản thì app dừng và báo cài lại.
- stdout chỉ dành cho giao thức. Mọi `console.log` của code sẵn có phải chuyển sang stderr, vì nhiều hàm na-hook in ra màn hình.
- `code` là mã ổn định để app hiện câu tiếng Việt; `message` gốc nằm trong phần "Chi tiết".

| Method | Dùng lại |
|---|---|
| `projects.list`, `.add`, `.hide`, `.progress` | `project-registry.js` |
| `projects.inspect` (thư mục game → engine, mức hỗ trợ, thiếu gì) | `detect.js`, phần dò Python/repak/NIKKE |
| `projects.create` | `projectInit` trong `cli.js` |
| `rows.page`, `rows.apply` | `batchProjectTranslations`, `applyProjectTranslations` |
| `guide.read`, `guide.write` | `translation-guide.js` |
| `agents.list`, `.connect`, `.disconnect`, `.check` | `agent-setup.js` (ngắt và kiểm tra là phần mới) |
| `jobs.start`, `jobs.cancel` | `projectExtract`, `extractLocale`, `importTables`, `setupPython`, `patchBuild`, `patchPreflight`, `packageRelease`, `packageGame` |
| `editor.open` | `startEditor` |

Thông báo: `project.changed`, `job.progress`, `job.done`.

### 4.3. Kho câu trong bộ nhớ (bắt buộc)
Đo ngày 2026-12-27 trên project NIKKE 603.602 câu: **mỗi lần lấy trang, tìm hay tính tiến độ mất khoảng 1,5 giây**, vì na-hook đọc lại toàn bộ file; tiến trình đo dùng khoảng 550 MB RAM. Lật trang như vậy không dùng được.

- `app-server` giữ dữ liệu của **một** project đang mở, đánh dấu bằng `progressStamp`. Đổi project thì bỏ dữ liệu cũ.
- Trước mỗi lần đọc, so lại dấu; khác thì nạp lại. Trong lúc nạp, app giữ trang cũ và hiện "Đang cập nhật".
- Ghi vẫn qua `applyProjectTranslations`, không ghi từ kho. Nếu kết quả có revision đúng bằng revision cũ + 1 thì chỉ cập nhật các dòng vừa sửa; ngoài ra nạp lại hết.
- Mục tiêu trên project NIKKE, cùng máy đã đo: lật trang và tìm kiếm dưới 300 ms sau lần nạp đầu; mở lần đầu dưới 3 giây.

### 4.4. Việc nặng
Bộ lấy chữ dùng `spawnSync`, sẽ làm treo `app-server` nếu chạy chung. Vì vậy mỗi việc chạy trong một tiến trình Node riêng, mỗi project một việc tại một thời điểm.

- Có nút Hủy: dừng đúng cây tiến trình của việc đó. File được ghi kiểu thay thế nguyên file nên bản dịch cũ còn nguyên; khóa bỏ lại do na-hook tự dọn.
- App hiện bước đang chạy và thời gian đã trôi qua. Không hiện phần trăm giả.
- Đóng app khi có việc đang chạy thì hỏi trước.

## 5. Giao diện

Tiếng Việt, sáng/tối theo Windows. Chuỗi giao diện để trong file tài nguyên để sau này thêm tiếng Anh. Thanh bên trái: **Project**, **Bản dịch**, **Kết nối AI**, **Cài đặt**.

## 6. Mục Project

```
┌ Project ───────────────────────────────── [+ Tạo project] [Thêm có sẵn] ┐
│ Tìm…                                                                     │
│ Nikke-viethoa     ███░░░░░░░ 22%   134.836 / 603.602    Cần xem lại 0    │
│   D:\Nikke-viethoa                [Mở bản dịch] [Giao cho AI] [⋯]        │
│ Game khác         ⚠ Không thấy thư mục game         [Chi tiết]           │
└──────────────────────────────────────────────────────────────────────────┘
```

- Cùng danh sách với `na-hook ui` (`~/.na-hook/projects.json`). Thêm ở nơi này thì nơi kia thấy.
- Menu ⋯: Mở thư mục, Lấy lại chữ từ game, Đóng gói bản dịch, Đổi thư mục game, Mở trang sửa trên trình duyệt, Bỏ khỏi danh sách. Bỏ khỏi danh sách **không xóa file**, và app nói rõ điều đó.
- Project không mở được vẫn nằm trong danh sách kèm lý do.
- **Giao cho AI [Đề xuất]:** sao chép một lời nhắn có đường dẫn project để dán vào Claude, Codex… Kết nối MCP xong, AI vẫn chưa biết phải mở project nào; nút này lấp chỗ đó. App không tự gửi gì cho AI.

### 6.1. Tạo project
1. Chọn thư mục game.
2. App hiện engine nhận ra được, mức hỗ trợ, thứ còn thiếu và file chạy chính của game. Có nhiều file khả nghi thì người dùng chọn; bước đóng gói cần thông tin này.
3. Chọn nơi lưu, mặc định `~/.na-hook/projects/<tên game>`. Không cho nằm trong thư mục game (na-hook đã chặn).
4. Tạo project, rồi hỏi **Lấy chữ từ game** ngay.

Bước tạo cũng cài sẵn `AGENTS.md`, skill và hướng dẫn dịch vào project, như na-hook đang làm.

### 6.2. Mức hỗ trợ khi lấy chữ

| Game | Cần thêm | Trong app |
|---|---|---|
| RPG Maker MV/MZ | Không | Lấy chữ một nút |
| Ren'Py | Python 3 | Lấy chữ một nút |
| Unity | Python 3, UnityPy, TypeTreeGeneratorAPI | Một nút; báo số phần không đọc được |
| Unreal | repak; có thể cần khóa AES | Một nút; có ô nhập khóa AES, không lưu lại |
| NIKKE | Python 3.11 trở lên và PyCryptodome; game đã tải dữ liệu tiếng Anh | Một nút, chỉ đọc. Nếu game đang cài bản Việt hóa thì na-hook từ chối; app giải thích phải khôi phục bản gốc trước |
| Engine khác | Tùy game | Vẫn tạo project; hiện "Chưa tự lấy chữ được, hãy giao cho AI" |
| Reverse:1999 | | Đang tạm dừng: xử lý như "Engine khác" |

Nhận ra NIKKE bằng `isNikke` trước khi xét Unity, vì NIKKE cũng là game Unity.

Lấy lại chữ sau khi game cập nhật giữ nguyên câu đã dịch và đánh dấu câu cần xem lại, theo quy tắc hợp nhất sẵn có. Kết quả luôn hiện: thêm bao nhiêu, giữ bao nhiêu, cần xem lại bao nhiêu, lỗi gì.

### 6.3. Khi thiếu công cụ [Đề xuất]
- **Python, repak:** app mở trang tải chính thức, chỉ chỗ đặt file và có nút "Kiểm tra lại". App không tự tải chương trình này.
- **Gói Python:** app liệt kê gói sẽ cài và nơi cài, người dùng đồng ý mới chạy. Gói đặt trong môi trường riêng của na-hook, không cài vào Python chung. NIKKE đã có cách này (`setupPython`). Unity cần một môi trường khác (ví dụ `~/.na-hook/python-unity`), vì `setupPython` tạo lại môi trường NIKKE từ đầu và sẽ xóa các gói Unity nếu dùng chung.

### 6.4. Đóng gói bản dịch

```
┌ Đóng gói: Nikke-viethoa ───────────────────────────────────────┐
│ Đã dịch 134.836 / 603.602. Câu chưa dịch giữ tiếng gốc.        │
│ ☐ Chỉ lấy câu đã duyệt                                         │
│ ⚠ Rủi ro khi dùng với game online …   ☐ Tôi đã đọc             │
│                                        [Hủy]  [Đóng gói]       │
└────────────────────────────────────────────────────────────────┘
```

- Dùng lại nguyên bộ đóng gói của na-hook. Kết quả là một file `.exe` trong `release/` của project, có chức năng gỡ và khôi phục file gốc. File cũ không bị ghi đè.
- Hỗ trợ: RPG Maker MV/MZ, Ren'Py, Unity, Unreal, NIKKE. Engine khác và Reverse:1999: nút bị mờ kèm lý do.
- **NIKKE:** hiện cảnh báo rủi ro khóa tài khoản và chỉ chạy khi người dùng đã đánh dấu đã đọc. Không có lựa chọn "Chỉ lấy câu đã duyệt", vì bộ đóng gói NIKKE chưa hỗ trợ. Nói rõ bản này chỉ hợp với phiên bản dữ liệu game lúc đóng gói.
- Game online khác vẫn bị na-hook chặn theo quy tắc sẵn có; app hiện lý do, không có nút bỏ qua.
- Đóng gói chỉ đọc thư mục game. Nếu bản dịch đã chép thẳng vào thư mục game thì na-hook từ chối; app hướng dẫn khôi phục file gốc trước.
- Xong, app hiện: số câu đã đưa vào, số câu bị giữ lại theo từng lý do, cảnh báo phông chữ, dung lượng, SHA-256, nút **Mở thư mục**.
- Luôn nhắc thử trên một bản sao của game trước khi gửi cho người khác. App không tự cài và không tự đăng file đi đâu.
- File tạo ra không ký số, nên Windows có thể cảnh báo người chơi.

### 6.5. Chọn thư mục game NIKKE và kiểm tra

Người dùng dễ chọn nhầm cấp: game nằm ở `<cài>\NIKKE\game`, còn dữ liệu chữ nằm ở `<cài>\Unity\…\saus`. App nhận bất kỳ thư mục nào trong bản cài, tự tìm ra đúng `NIKKE\game`, rồi hiện đường dẫn tìm được để người dùng xác nhận.

```
┌ Thư mục game ──────────────────────────────────────────────────┐
│ [D:\Nikke                                          ] [Chọn…]   │
│ Đã tìm thấy NIKKE tại D:\Nikke\NIKKE\game                      │
│  ✓ Có nikke.exe và nikke_Data                                  │
│  ✓ Đúng cấu trúc thư mục cài                                   │
│  ✓ Đọc được danh mục dữ liệu (catalog.ndb)                     │
│  ✗ Chưa có dữ liệu chữ. Hãy mở game, tải xong dữ liệu rồi      │
│    bấm Kiểm tra lại.                                           │
└────────────────────────────────────────────────────────────────┘
```

| Điều kiện | Không đạt thì |
|---|---|
| Có `nikke.exe` và `nikke_Data` | Không nhận là NIKKE; không cho tiếp tục như project NIKKE |
| Nằm đúng tại `NIKKE\game` của bản cài | Không cho tiếp tục, vì lấy chữ và đóng gói đều dựa vào cấu trúc này |
| `catalog.ndb` có và đọc được | Vẫn tạo được project, chưa cho lấy chữ. Phân biệt "chưa có" với "không có quyền đọc" |
| Có ít nhất một bảng chữ `.lsc` đúng định dạng | Vẫn tạo được project, chưa cho lấy chữ |

- Kiểm tra chỉ đọc file, không chạy game và không sửa gì. App nói rõ "dữ liệu có mặt", không hứa mọi bảng đều đọc được.
- Kiểm tra chạy lại trước khi lấy chữ và trước khi đóng gói, vì game có thể đã bị gỡ hoặc di chuyển.
- **Đổi thư mục game:** dùng khi game bị chuyển ổ đĩa, hoặc project nhận từ người khác trỏ tới đường dẫn không có trên máy. Bản dịch giữ nguyên, chỉ đổi đường dẫn. Với NIKKE, thư mục mới phải qua hai điều kiện đầu. Với game khác, file chạy chính đã lưu phải có trong thư mục mới; nếu project chưa lưu file chạy thì app hiện engine nhận ra được và yêu cầu xác nhận.

## 7. Mục Bản dịch

```
┌ Nikke-viethoa ▾ ── [Chưa dịch ▾] [Nguồn ▾] [Tìm… Ctrl+F] ── Hướng dẫn dịch ┐
│ ☐ │ Tiếng gốc                     │ Bản dịch                  │ Trạng thái │
│ ☐ │ Commander, {0} is waiting.    │ Chỉ huy, {0} đang đợi.    │ ✓ Đã duyệt │
│ ☐ │ All clear.                    │ An toàn.                  │ Đã dịch    │
│ ☐ │ <b>Encounter!</b>             │                           │ Chưa dịch  │
│ ── Đã chọn 2: [Duyệt] [Yêu cầu sửa] ───── Trang 1 / 6.037  ‹ › ──────────  │
├────────────────────────────────────────────────────────────────────────────┤
│ Gốc:  <b>Encounter!</b>            Vị trí: d_main_24_…                     │
│ Dịch: [<b>Chạm địch!</b>                                                 ] │
│       Ghi chú: [        ]         [Lưu Ctrl+S] [Lưu và duyệt Ctrl+Enter]   │
└────────────────────────────────────────────────────────────────────────────┘
```

- **Phân trang 100 câu, không cuộn vô tận [Đề xuất].** Bảng 600 nghìn dòng cao thấp khác nhau vượt giới hạn chiều cao trang của trình duyệt, và số trang giúp quay lại chỗ cũ.
- Bộ lọc: Tất cả, Chưa dịch, Cần xem lại, Chưa duyệt, Yêu cầu sửa, Có cảnh báo, Đã duyệt, Đổi sau cập nhật game. Ánh xạ sang bộ lọc có sẵn của `batchProjectTranslations`.
- Lọc thêm theo file nguồn và đoạn đầu của vị trí câu, để đọc nguyên một cảnh theo thứ tự.
- Tìm trong cả tiếng gốc và bản dịch, không phân biệt hoa thường.
- Thẻ, biến và ký tự xuống dòng được tô màu. Nội dung game luôn hiện dưới dạng chữ, **không bao giờ chạy như HTML**.
- na-hook từ chối câu làm mất thẻ hoặc biến; app hiện lý do cạnh ô nhập và giữ nguyên chữ vừa gõ.
- Lưu không tự duyệt. Sửa nội dung một câu đã duyệt thì câu đó mất dấu duyệt (quy tắc sẵn có).
- Chuyển câu, chuyển trang, đổi project hoặc đóng app khi còn chữ chưa lưu thì hỏi: Lưu, Bỏ, Ở lại.

### 7.1. Khi AI đang dịch cùng lúc
- App xem project có đổi không mỗi 2 giây. Có đổi thì làm mới trang nhưng không đụng ô đang gõ.
- Mỗi lần lưu gửi kèm bản dịch app đã đọc (`expected_value`) và tiếng gốc đã đọc (`expected_key`). Nếu câu đã bị đổi, **không ghi đè** mà hiện:

```
Câu này vừa được sửa ở nơi khác.
  Bản hiện tại:  Đụng độ!
  Bản của bạn:   Chạm địch!
  [Dùng bản hiện tại]  [Dùng bản của tôi]  [Sửa tiếp]
```

- "Dùng bản của tôi" gửi lại với giá trị hiện tại vừa đọc, nên nếu câu đổi thêm lần nữa thì vẫn bị chặn.
- Gặp khóa ghi, app tự thử lại trong 10 giây rồi mới báo. App không bao giờ xóa file khóa.
- Duyệt nhiều câu cũng gửi `expected_value` từng câu; câu nào bị đổi thì bỏ qua và báo số lượng.

### 7.2. Hướng dẫn dịch
Ô soạn `translation-guide.md`, có số byte trên giới hạn 12 KiB. Lưu kèm hash đã đọc; AI đã sửa file thì hiện cả hai bản để gộp tay.

## 8. Mục Kết nối AI

```
┌ Kết nối AI ─────────────────────────────────────────────────────────────┐
│ Claude Code      ● Đã kết nối                       [Kiểm tra] [Ngắt]   │
│ Codex            ● Đang dùng bản na-hook khác       [Chuyển sang app]   │
│ Cursor           ○ Chưa kết nối                     [Kết nối]           │
│ opencode         ⚠ File cấu hình có chú thích       [Xem cách làm]      │
│ Không thấy trên máy: Gemini CLI, Windsurf…                              │
└─────────────────────────────────────────────────────────────────────────┘
```

Tám AI: Claude Code, Claude Desktop, Codex, VS Code (Copilot), Cursor, opencode, Gemini CLI, Windsurf. Chỉ xử lý cấu hình cấp người dùng.

| Trạng thái | Nghĩa |
|---|---|
| Chưa kết nối | Không có mục `na-hook` |
| Đã kết nối | Mục `na-hook` trỏ tới bản đi kèm app |
| Đang dùng bản khác | Trỏ tới na-hook khác, ví dụ bản cài bằng npm. App không tự đổi |
| Hỏng | Chương trình hoặc file được trỏ tới không còn |
| Không đọc được | File sai định dạng hoặc có chú thích; app đưa đoạn cấu hình để dán tay |

- **Kết nối:** theo `configureClient` sẵn có: ưu tiên lệnh riêng của Claude Code và Codex, còn lại sửa file. Trước khi sửa, app cho xem file nào sẽ đổi. Mọi đường, kể cả khi dùng lệnh của AI, đều sao lưu file trước; hiện na-hook chỉ sao lưu khi tự sửa file.
- **Ngắt (mới):** chỉ gỡ mục `na-hook`, gồm cả bảng con trong file TOML, rồi để nguyên phần còn lại. Có xác nhận và sao lưu.
- **Kiểm tra (mới):** đọc lại lệnh trong cấu hình, chạy thử, bắt tay MCP và lấy danh sách công cụ, tối đa 15 giây, rồi dừng tiến trình vừa chạy. Kết quả ghi đúng điều đã kiểm: "na-hook khởi động được, có N công cụ". Không nói AI đã nạp, vì app không biết điều đó.
- Sau khi kết nối hoặc ngắt, nhắc khởi động lại AI. App không tự tắt AI.
- Claude Code có thể nhận na-hook qua plugin thay vì file cấu hình. Bản đầu không dò plugin; màn hình có một dòng ghi chú về việc này.

## 9. Bộ cài và cập nhật

### 9.1. Bộ cài
- Windows x64, một file `.exe`, cài cho người dùng hiện tại, không cần quyền quản trị. Dùng Inno Setup **[Đề xuất]**.
- **Không dùng MSIX.** MSIX có thể chuyển hướng việc ghi vào AppData sang vùng riêng của app, khiến cấu hình AI sửa xong mà AI không thấy.
- Kèm sẵn: app và .NET (self-contained), Node LTS, na-hook cùng thư viện. Riêng Node (khoảng 96 MB) và thư viện (khoảng 62 MB) đã khoảng 160 MB trước khi nén.
- Thiếu WebView2 thì bộ cài chạy trình cài WebView2 của Microsoft; bước này cần mạng.
- Gỡ app: hỏi có gỡ kết nối AI đang trỏ tới app không, mặc định có. Không xóa project hay `~/.na-hook`.

### 9.2. Đường dẫn cho AI phải bền qua cập nhật
AI đang mở có thể đang chạy `node.exe` của app, và Windows không cho ghi đè chương trình đang chạy.

```
<thư mục cài>\
  app\                      giao diện
  runtime\node\node.exe     ít thay đổi
  runtime\mcp.js            cố định; cấu hình AI trỏ vào đây
  runtime\current.json      phiên bản đang dùng
  runtime\versions\<ver>\   na-hook và thư viện
```

- `mcp.js` đọc `current.json` rồi chạy đúng phiên bản, nên cập nhật không phải sửa lại cấu hình AI.
- Bản mới cài vào thư mục phiên bản mới, xong mới đổi `current.json`. Phiên AI đang mở tiếp tục dùng bản cũ đến khi khởi động lại. Thư mục cũ được dọn ở lần mở app sau, nếu không còn bị dùng.
- Khi đổi phiên bản Node mà `node.exe` đang bị dùng: đổi tên file cũ, đặt file mới, dọn sau. Bộ cài không được tắt AI của người dùng.

### 9.3. Cập nhật
- Tối đa mỗi ngày một lần, app hỏi GitHub Releases xem có bản mới. Có thì hiện thông báo; người dùng bấm mới tải và cài. Tắt được trong Cài đặt.
- So SHA-256 của file tải về với giá trị đi kèm bản phát hành trước khi chạy.
- Không thu thập dữ liệu sử dụng, không gửi đường dẫn hay nội dung project.

### 9.4. Phát hành
Thêm một job Windows vào workflow phát hành: build app, kiểm thử, tạo bộ cài và file SHA-256, đính vào cùng bản phát hành với `na-hook.zip`. Job này hỏng thì không chặn gói npm.

**Rủi ro phải nói trước với người dùng:** bản đầu không ký số **[Đề xuất]**, nên Windows SmartScreen có thể cảnh báo. Bộ cài kèm Frida nên phần mềm diệt virus cũng có thể báo nhầm. README ghi rõ điều này; không hướng dẫn tắt diệt virus. Mua chứng chỉ ký số là quyết định riêng về sau.

## 10. Khi có lỗi

| Tình huống | App làm gì |
|---|---|
| `app-server` dừng bất ngờ | Tự khởi động lại một lần, giữ chữ đang gõ. Dừng lần nữa thì hiện lỗi và nút thử lại. Không tự gửi lại lệnh ghi chưa có kết quả, mà đọc lại câu đó trước |
| Thư mục project hoặc game mất | Đánh dấu trong danh sách, cho thêm lại từ nơi mới |
| File bản dịch hỏng | Không ghi gì, hiện file và lỗi |
| Hết dung lượng, không có quyền ghi | Báo lỗi, giữ chữ đang gõ |

Nhật ký ở `%LOCALAPPDATA%\na-hook-studio\logs`, giữ 7 ngày; không ghi nội dung câu dịch, khóa AES hay nội dung cấu hình AI. Có nút mở thư mục nhật ký.

## 11. Ba đợt

Mỗi đợt có kế hoạch riêng và dùng được khi xong.

1. **Project, đóng gói và Kết nối AI.** Khung app, `app-server`, tạo project, lấy chữ, đóng gói, nối AI. Chạy từ bản build trên máy, chưa phát hành.
2. **Bản dịch.** Kho câu trong bộ nhớ, bảng, sửa, duyệt, xung đột, hướng dẫn dịch.
3. **Bộ cài và cập nhật.** Phát hành công khai lần đầu sau đợt này.

Bố cục thư mục ở mục 9.2 phải có từ đợt 1, vì cấu hình AI đã trỏ vào đó.

## 12. Kiểm thử

- **Node** (theo kiểu `test/*.js` hiện có): giao thức kể cả khi code in ra màn hình; kho câu nạp lại khi tiến trình khác ghi; hai bên cùng sửa một câu; ngắt kết nối với JSON, TOML có bảng con, JSONC; phần cấu hình khác không đổi; kiểm tra MCP khi chạy được, khi treo và khi hỏng. Luôn dùng thư mục home giả, không đụng cấu hình thật.
- **C#:** `NaHookClient` với tiến trình giả: trả lời lộn thứ tự, tiến trình chết, lỗi, tiếng Việt có dấu.
- **Tốc độ:** dữ liệu tự sinh 600 nghìn câu, theo mục tiêu ở 4.3.
- **Bằng tay trước khi phát hành:** máy Windows 11 và Windows 10 sạch, không có Node; đường dẫn có dấu tiếng Việt và khoảng trắng; cập nhật khi Claude hoặc Codex đang mở; gỡ cài đặt.
- Thử lấy chữ trên bản sao game hoặc game mẫu. Không thử trên tài khoản game online.

## 13. Để người làm tự quyết
Thư viện giao diện, màu sắc, biểu tượng, cách chia component, cấu trúc lớp C#, chi tiết tên trường trong giao thức, phiên bản Node LTS cụ thể (phải qua hết bộ kiểm thử), cách tách phần dùng lại khỏi `cli.js`.
