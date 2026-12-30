# na-hook Studio

App Windows để quản lý project dịch, đóng gói bản dịch và kết nối na-hook với các AI trên máy. Chỉ muốn dùng thì [tải bộ cài](../README.md#app-na-hook-studio); trang này dành cho người sửa app.

App là lớp giao diện của na-hook. Mọi việc đọc, ghi project và sửa cấu hình AI đều do na-hook làm; app không tự ghi các file đó.

## Cần có

- Windows 10 1809 trở lên, x64
- .NET SDK 10 và workload MAUI: `dotnet workload install maui-windows`
- Node.js 22.13 trở lên có trong PATH, để chạy test

## Dựng và chạy

```powershell
pwsh app/build.ps1                # dựng app và phần chạy nền vào app/dist
app/dist/app/NaHookStudio.exe
```

| Tùy chọn | Tác dụng |
|---|---|
| `-RuntimeOnly` | Chỉ dựng phần chạy nền: Node, na-hook và điểm vào MCP |
| `-AppOnly` | Chỉ dựng cửa sổ app |
| `-Installer` | Dựng xong thì tạo thêm bộ cài và file SHA-256 trong `app/dist/installer`. Cần Inno Setup 6.6 trở lên: `winget install JRSoftware.InnoSetup` |
| `-Out <thư mục>` | Dựng vào thư mục khác. Thư mục phải trống hoặc do script này tạo |

Chạy app từ Visual Studio hay `dotnet run` thì chỉ cho app biết phần chạy nền nằm ở đâu:

```powershell
$env:NA_HOOK_STUDIO_RUNTIME = "$PWD\app\dist\runtime"
```

Sửa mã trong `src/` của na-hook thì phải chạy lại `-RuntimeOnly`, vì `app/dist/runtime` là bản sao.

> Bấm **Kết nối** trong bản tự dựng sẽ ghi đường dẫn `app/dist/runtime` vào cấu hình AI. Hãy bấm **Ngắt** trước khi xóa thư mục đó.

## Kiểm thử

```powershell
dotnet test app/tests/NaHook.Studio.Core.Tests
npm test                          # gồm các test app-*.js của phần chạy nền
pwsh app/installer/test.ps1 -Setup app/dist/installer/NaHookStudio-Setup-<phiên bản>.exe
```

Bài thử bộ cài sẽ cài, cập nhật rồi gỡ thật trong thư mục tạm. Nó không chạy trên máy đang cài na-hook Studio, và cần trong PATH một bản Node khác bản đi kèm app.

## Cấu trúc

| Chỗ | Việc |
|---|---|
| `app/src/NaHook.Studio.Core` | Nói chuyện với na-hook, logic từng màn hình, mọi câu chữ (`Strings.resx`). Không phụ thuộc giao diện |
| `app/src/NaHook.Studio` | Cửa sổ MAUI và các trang Blazor |
| `app/runtime/mcp.js` | Điểm vào MCP cố định mà cấu hình AI trỏ tới. Nó đọc `current.json` để chạy đúng phiên bản |
| `app/runtime/disconnect.js` | Trình gỡ gọi file này để ngắt các AI đang trỏ tới app |
| `app/installer` | Bộ cài Inno Setup, câu chữ tiếng Việt của nó và bài thử |
| `src/app` | `na-hook app-server`: phần chạy nền mà app gọi |

## Bộ cài

```
<nơi cài>\
  app\                      cửa sổ app và .NET
  runtime\node\node.exe     cấu hình AI trỏ vào đây
  runtime\mcp.js
  runtime\current.json      phiên bản đang dùng
  runtime\versions\<ver>\   na-hook và thư viện
```

- AI có thể đang chạy `node.exe` lúc cập nhật. Bộ cài không tắt AI: nó đổi tên file đang bị dùng rồi đặt file mới vào, và ghi `current.json` sau cùng.
- App dọn phiên bản cũ và các file đã đổi tên ở lần mở sau, khi không còn AI nào dùng.
- App hỏi GitHub về bản mới mỗi ngày tối đa một lần (`UpdatesViewModel`). Trạng thái và bộ cài tải về nằm ở `%LOCALAPPDATA%\na-hook-studio\updates`. Chỉ bản được cài bằng bộ cài mới có phần này; bản tự dựng thì không.
- App chạy bộ cài với `/SILENT /UPDATE=1` rồi tự đóng. Bộ cài chờ app đóng hẳn (tối đa 30 giây), cài, rồi mở lại app.
- Đổi tên file bộ cài hay file `.sha256` thì các app đang dùng sẽ không thấy bản mới.
- Đẩy tag `v*` thì job `desktop-installer` trong `release.yml` dựng, thử rồi đính bộ cài vào bản phát hành. Job này hỏng không chặn gói npm; sửa xong có thể chạy lại riêng nó.

## Giao thức

App chạy `na-hook app-server` và trao đổi mỗi dòng một JSON (UTF-8) qua stdin/stdout. App gửi `hello` trước tiên; khác số `protocol` thì app dừng và báo.

```
→ {"id":1,"method":"hello","params":{"mcpCommand":["…\\node.exe","…\\mcp.js"]}}
← {"id":1,"result":{"protocol":1,"version":"0.21.0"}}
→ {"id":2,"method":"jobs.start","params":{"kind":"extract","root":"D:\\Du-an"}}
← {"id":2,"result":{"job":"job-1"}}
← {"event":"job.progress","data":{"job":"job-1","step":"read","line":null}}
← {"event":"job.done","data":{"job":"job-1","status":"ok","result":{…}}}
```

- Lỗi có dạng `{"id":…,"error":{"code","message","details"}}`. App hiện câu tiếng Việt theo `code`; `message` chỉ nằm trong "Chi tiết". Thêm mã lỗi mới thì thêm `Error_<code>` vào `Strings.resx`.
- Tham số viết `camelCase`, kết quả và sự kiện viết `snake_case`.
- Đóng stdin là yêu cầu dừng: app-server dừng hết tác vụ rồi thoát. Lần lưu bản dịch đang chạy được làm xong trước.
- `rows.*` (mục Bản dịch) giữ project đang mở trong bộ nhớ của một tiến trình riêng (`src/app/rows.js`), đọc lại khi file đổi, và bỏ khỏi bộ nhớ sau 10 phút không dùng. Ghi vẫn qua `applyProjectTranslations`.

Nhật ký của app nằm ở `%LOCALAPPDATA%\na-hook-studio\logs`, giữ 7 ngày. Không ghi câu dịch, khóa AES hay nội dung cấu hình AI vào đó.
