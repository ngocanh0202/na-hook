# na-hook Studio

App Windows để quản lý project dịch, đóng gói bản dịch và kết nối na-hook với các AI trên máy. App đang phát triển, chưa phát hành.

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
```

## Cấu trúc

| Chỗ | Việc |
|---|---|
| `app/src/NaHook.Studio.Core` | Nói chuyện với na-hook, logic từng màn hình, mọi câu chữ (`Strings.resx`). Không phụ thuộc giao diện |
| `app/src/NaHook.Studio` | Cửa sổ MAUI và các trang Blazor |
| `app/runtime/mcp.js` | Điểm vào MCP cố định mà cấu hình AI trỏ tới. Nó đọc `current.json` để chạy đúng phiên bản |
| `src/app` | `na-hook app-server`: phần chạy nền mà app gọi |

## Giao thức

App chạy `na-hook app-server` và trao đổi mỗi dòng một JSON (UTF-8) qua stdin/stdout. App gửi `hello` trước tiên; khác số `protocol` thì app dừng và báo.

```
→ {"id":1,"method":"hello","params":{"mcpCommand":["…\\node.exe","…\\mcp.js"]}}
← {"id":1,"result":{"protocol":1,"version":"0.13.0"}}
→ {"id":2,"method":"jobs.start","params":{"kind":"extract","root":"D:\\Du-an"}}
← {"id":2,"result":{"job":"job-1"}}
← {"event":"job.progress","data":{"job":"job-1","step":"read","line":null}}
← {"event":"job.done","data":{"job":"job-1","status":"ok","result":{…}}}
```

- Lỗi có dạng `{"id":…,"error":{"code","message","details"}}`. App hiện câu tiếng Việt theo `code`; `message` chỉ nằm trong "Chi tiết". Thêm mã lỗi mới thì thêm `Error_<code>` vào `Strings.resx`.
- Tham số viết `camelCase`, kết quả và sự kiện viết `snake_case`.
- Đóng stdin là yêu cầu dừng: app-server dừng hết tác vụ rồi thoát.

Nhật ký của app nằm ở `%LOCALAPPDATA%\na-hook-studio\logs`, giữ 7 ngày. Không ghi câu dịch, khóa AES hay nội dung cấu hình AI vào đó.
