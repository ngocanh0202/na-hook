# na-frida — CLI Frida để "mổ" game (npm / npx)

CLI dựa trên **Frida** (Node.js). Gõ 1 lệnh là tự:
nhận diện engine → attach/spawn → hook đúng tầng (Lua / Unity-Mono / export tùy ý)
→ bắt & lưu chuỗi text động → search / dump ra TSV. Không sửa file game gốc.

## Cài đặt & chạy

```bash
# Cách 1: dùng thử ngay qua npx (tải + chạy, không cần cài global)
npx na-frida
npx na-frida run "C:\Games\Reverse 1999"

# Cách 2: cài global rồi gọi thẳng lệnh
npm i -g na-frida
na-frida                 # dùng thư mục hiện tại (cwd)
na-frida run "C:\Games\Reverse 1999"   # hoặc: na-frida "C:\Games\Reverse 1999"
```

> `frida` là dependency nên tự được cài theo. Nếu muốn bảng import trong `/pe`,
> thêm: `npm i -g pe-library`.

### Hai kiểu gọi (đúng như bạn yêu cầu)
| Lệnh | Ý nghĩa |
|---|---|
| `na-frida` | Trỏ vào **thư mục hiện tại** (nơi bạn đang đứng) |
| `na-frida run "C:\Games\Reverse 1999"` | Trỏ vào **thư mục khác** |
| `na-frida "C:\Games\Reverse 1999"` | Tương đương `run` (positional) |

Mở app sẽ tự `/scan` thư mục đó, in engine/arch/runtime, rồi vào REPL:

```
fg> /help
```

## Lệnh trong REPL (`/ <command>`)

### Phân tích tĩnh (không cần chạy game, không cần frida)
| Lệnh | Ý nghĩa |
|---|---|
| `/scan [path]` | Nhận diện engine/runtime/arch |
| `/info` | Xem lại kết quả scan |
| `/files [subdir]` | Liệt kê file theo size (tìm file data) |
| `/pe <file>` | Info PE + bảng import (hiện `lua_*`, `mono*`) |
| `/strings <file> [minlen]` | Trích chuỗi ASCII/UTF16 từ bất kỳ file nào |

### Động (Frida)
| Lệnh | Ý nghĩa |
|---|---|
| `/attach <name\|pid>` | Attach vào tiến trình đang chạy |
| `/spawn <exe> [args]` | Khởi động game với Frida inject (tạm dừng) |
| `/resume` | Chạy tiếp sau spawn + hook |
| `/modules` | Liệt kê module của tiến trình |
| `/hook <lua\|unity_mono\|generic\|auto>` | Nạp script hook |
| `/hook_exports <n1,n2,...> [--arg N] [--enc ansi\|utf16]` | Hook export tùy ý theo tên (điểm mở rộng) |
| `/log [n]` | Xem n chuỗi bắt được gần nhất |
| `/search <pattern>` | Tìm trong dữ liệu đã bắt (regex/substring) |
| `/dump <out.txt>` | Xuất ra TSV: `fn \t text` |
| `/events [n]` | Log info/error của hook |

`/help` · `/quit`

## Luồng cho R1999 (game có Lua)

```
na-frida run "C:\Games\Reverse 1999"
fg> /hook lua
fg> /attach reverse1999.exe        (hoặc /spawn "C:\...\reverse1999.exe" rồi /resume)
   ...chơi game, đi qua nội dung...
fg> /log 50
fg> /search Timekeeper
fg> /dump en_strings.tsv
```

`en_strings.tsv`:
```
lua_tolstring	The clock has stopped.
lua_tolstring	Timekeeper, we must go.
```
→ nguồn **tiếng Anh gốc** để dịch sang Việt.

## Mở rộng cho engine khác
- Mỗi engine = 1 file `.js` trong `src/hooks/`. Thêm file → tự có lệnh `/hook <tên>`.
- Không viết JS: `/hook_exports lua_getglobal,lua_setglobal --arg 1 --enc ansi`.
- Chưa biết hook gì: `/hook generic` liệt kê export ứng viên (`*string*`,`*localiz*`…) rồi chọn.

| Engine | Cách bắt text |
|---|---|
| Lua (R1999, Genshin…) | `/hook lua` — sẵn có, tốt |
| Unity **Mono** | `/hook unity_mono` |
| Unity **IL2CPP** | Frida khó → dùng **AssetRipper** dump assetbundle |
| Unreal C++ / native | `/hook generic` + `/hook_exports`, hoặc `/strings` file `.ini/.txt` |

## Cấu trúc
```
bin/na-frida.js        # entry (shebang) - lệnh `na-frida`
src/cli.js             # REPL + lệnh /...
src/detect.js          # nhận diện engine/runtime/arch
src/pe.js              # PE header, string, import table
src/frida-ctrl.js      # attach/spawn/hook/buffer
src/hooks/{lua,unity_mono,generic}.js   # agent scripts (Frida)
```

## Lưu ý an toàn & giới hạn
- **IL2CPP**: không export `mono_*` → bắt ít; AssetRipper chắc chắn hơn.
- **Anti-cheat online** (EAC/BattlEye/Vanguard): inject có thể bị chặn/ban — chỉ dùng cho game offline/single-player.
- Chỉ **đọc/ghi log trong RAM**, không sửa file game trên đĩa.

## License
MIT

## Cài đặt (Install) — không cần giữ thư mục code

One-liner kiểu `iex (irm …)` chỉ chạy được khi package được **host ở một URL công khai**.
Có 2 cách, cả hai đều cho lệnh `na-frida` dùng toàn cục (không cần folder):

### Cách A — Publish lên npm (khuyến nghị, gọn nhất)
```powershell
# làm 1 lần (cần tài khoản npm):
npm login
npm publish            # chạy trong thư mục na-frida/
```
Sau đó bất kỳ ai cài bằng:
```powershell
npm install -g na-frida     # ra lệnh `na-frida` toàn cục, tự kèm frida
npm update -g na-frida      # cập nhật sau này
```

### Cách B — GitHub Releases + script cài (đúng kiểu iex/irm bạn hỏi)
1. Push repo [`ngocanh0202/na-frida`](https://github.com/ngocanh0202/na-frida) lên GitHub.
2. Tạo **Release**, đính kèm file `na-frida.zip`.
3. Chạy:
```powershell
iex (irm https://raw.githubusercontent.com/ngocanh0202/na-frida/main/install.ps1)
```
(macOS/Linux: `curl -fsSL https://raw.githubusercontent.com/ngocanh0202/na-frida/main/install.sh | bash`)

> Script tự tải zip mới nhất từ Release, cài vào thư mục riêng (`%LOCALAPPDATA%\na-frida`, tự kèm frida) và tạo lệnh `na-frida` toàn cục. Chạy lại script = cập nhật.
