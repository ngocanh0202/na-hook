# na-hook — CLI Frida để "mổ" game (npm / npx)

CLI dựa trên **Frida** (Node.js). Gõ 1 lệnh là tự:
nhận diện engine → attach/spawn → hook đúng tầng (Lua / Unity-Mono / export tùy ý)
→ bắt & lưu chuỗi text động → search / dump ra TSV. Không sửa file game gốc.

## Cài đặt & chạy

```bash
# Cách 1: dùng thử ngay qua npx (tải + chạy, không cần cài global)
npx na-hook
npx na-hook run "C:\Games\Reverse 1999"

# Cách 2: cài global rồi gọi thẳng lệnh
npm i -g na-hook
na-hook                 # dùng thư mục hiện tại (cwd)
na-hook run "C:\Games\Reverse 1999"   # hoặc: na-hook "C:\Games\Reverse 1999"
```

> `frida` là dependency nên tự được cài theo. Nếu muốn bảng import trong `/pe`,
> thêm: `npm i -g pe-library`.

### Hai kiểu gọi (đúng như bạn yêu cầu)
| Lệnh | Ý nghĩa |
|---|---|
| `na-hook` | Trỏ vào **thư mục hiện tại** (nơi bạn đang đứng) |
| `na-hook run "C:\Games\Reverse 1999"` | Trỏ vào **thư mục khác** |
| `na-hook "C:\Games\Reverse 1999"` | Tương đương `run` (positional) |

Mở app sẽ tự `/scan` thư mục đó, in engine/arch/runtime, rồi vào REPL:

```
fg> /help
```

## Lệnh trong REPL (`/ <command>`)

### Phân tích tĩnh (không cần chạy game, không cần frida)
| Lệnh | Ý nghĩa |
|---|---|
| `/scan [path]` | Nhận diện engine/runtime/arch |
| `/profile [path] [--json]` | **Hồ sơ game đầy đủ**: scan + import table của exe chính + file data lớn + gợi ý lệnh tiếp theo. `--json` = JSON thuần, paste thẳng vào AI |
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
| `/hook <lua\|unity_mono\|unreal\|godot\|generic\|auto>` | Nạp script hook |
| `/hook_exports <n1,n2,...> [--arg N] [--enc ansi\|utf16]` | Hook export tùy ý theo tên (điểm mở rộng) |
| `/list_hooks` | Liệt kê tất cả hook scripts có sẵn |

### Dịch runtime (translation workflow)
| Lệnh | Ý nghĩa |
|---|---|
| `/translate <file>` | Inject translations từ file JSON (mặc định utf8) |
| `/inject <file> [utf8\|utf16]` | Inject translations với encoding tùy chọn |

### Khác
| Lệnh | Ý nghĩa |
|---|---|
| `/log [n]` | Xem n chuỗi bắt được gần nhất |
| `/search <pattern>` | Tìm trong dữ liệu đã bắt (regex/substring) |
| `/dump <out.txt>` | Xuất ra TSV: `fn \t text` |
| `/events [n]` | Log info/error của hook |

`/help` · `/quit`

## Quy trình dịch game 6 bước (translation workflow)

na-hook hỗ trợ pipeline dịch runtime hoàn chỉnh: **phát hiện tag → bắt chuỗi → dịch có bảo toàn tag → inject runtime**.

### Bước 1 — Quét & tạo hồ sơ game
```bash
na-hook profile "C:\Games\X" --json     # JSON thuần (cho AI)
```

### Bước 2 — Attach + hook để bắt chuỗi
```bash
fg> /spawn reverse1999.exe
fg> /hook lua
fg> /resume
    ...chơi game...
fg> /log 50
fg> /dump en_strings.tsv
```

### Bước 3 — Phát hiện tag engine (Unity `$C$`, Unreal `#`, Godot `%`)
```bash
fg> /hook tag_detect   # tự động phân loại chuỗi theo engine
```

### Bước 4 — Dịch với bảo toàn tag
Tạo file `translations.json` (dùng AI dịch, giữ nguyên tag):
```json
{ "strings": [
  { "key": "The clock has stopped.", "value": "Đồng hồ đã dừng lại." },
  { "key": "$C$Timekeeper, we must go.$C$", "value": "$C$Người giữ thời gian, chúng ta phải đi.$C$" }
]}
```

### Bước 5 — Inject runtime
```bash
fg> /inject translations.json utf8
    # hoặc: /translate translations.json (utf8 mặc định)
```

### Bước 6 — Kiểm tra
Chơi game → text đã được dịch sang tiếng Việt, tag engine được giữ nguyên.

---

## Quy trình làm việc với một game mới (scan → AI → hook)

Mỗi game khác nhau, đúng — nhưng na-hook chỉ làm phần **phổ quát**: nhận diện engine theo dấu vết file/thư mục, đọc import table PE, liệt kê file data. Phần **cá nhân hóa** (game này nên hook hàm nào, arg thứ mấy, encoding gì) do AI quyết định dựa trên hồ sơ game.

### Bước 1 — Quét & tạo hồ sơ game
```bash
na-hook profile "C:\Games\X"            # đọc cho người
na-hook profile "C:\Games\X" --json     # JSON thuần (cho AI) — không cần frida, không cần chạy game
```
Hoặc trong REPL: `/profile [path] [--json]`.

Hồ sơ gồm: engine (Unity/Unreal/Godot/Electron), IL2CPP hay Mono, runtime (Lua/.NET/V8…), kiến trúc 32/64, tên exe chính, các hàm `lua_*`/`mono*` trong import table, top file data lớn.

### Bước 2 — Dúi hồ sơ vào AI để được tư vấn đúng game
Paste JSON + prompt này (ChatGPT/Claude/Gemini… đều được):
```
Bạn là chuyên gia reverse engineering game Windows. Dưới đây là hồ sơ na-hook
của một game:
<JSON>
Hãy cho tôi chuỗi lệnh na-hook CỤ THỂ, đúng thứ tự, để bắt text của game này
(đối thoại, menu, mô tả vật phẩm). Chỉ dùng các lệnh có thật: /attach,
/spawn, /resume, /modules, /hook <lua|unity_mono|unreal|godot|generic|auto>,
/hook_exports <tên,...> [--arg N] [--enc ansi|utf16], /log, /search,
/dump. Nếu hồ sơ thiếu thông tin thì nói rõ lệnh nào tôi cần chạy thêm để
bổ sung (vd /pe <file>, /strings <file>).
```

### Bước 3 — Chạy đúng lệnh AI chỉ định trong REPL
```bash
na-hook "C:\Games\X"
fg> /spawn reverse1999.exe      # theo hướng dẫn của AI
fg> /hook lua
fg> /resume
   ...chơi game, đi qua nội dung...
fg> /log 50
fg> /dump en_strings.tsv
```

### Bước 4 — Chưa bắt được gì? Thang leo fallback
1. `/files` → chọn file data lớn chưa rõ định dạng → `/strings <file> 6` xem có text không.
2. `/pe <exe>` → đọc import table, tìm hàm lạ (không phải `lua_*`/`mono*`) → `/hook_exports <tên> --arg 1 --enc utf16` thử từng arg/encoding.
3. Unity **IL2CPP** → Frida khó; chuyển **AssetRipper** dump asset bundle (na-hook vẫn dùng được để xác nhận IL2CPP qua `/profile`).
4. Game pack text vào file riêng (.pak/.assetbundle) → giải nén bằng tool chuyên dụng, na-hook chỉ phụ trách phần dynamic trong RAM.

## Luồng cho R1999 (game có Lua)

```
na-hook run "C:\Games\Reverse 1999"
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
| Unreal C++ / native | `/hook unreal` — tự động hook FString/FText/MessageBox |
| Godot (GDNative/GDExtension) | `/hook godot` — tự động hook godot_print/godot_push_error |

### Hook dịch thuật
| Hook | Mục đích |
|---|---|
| `/hook tag_detect` | Phân loại chuỗi theo tag engine (`$C#`, `%%`, `##`…) |
| **Translation workflow** | Inject runtime: tạo `translations.json` → `/inject translations.json utf8` |

### DLL Proxy (không cần Frida)
Tự sinh C++ DLL proxy để intercept string functions tại mức native:
```bash
# Dùng MCP tool dll_proxy_generate hoặc gọi trực tiếp từ code
```
Proxy tự động load translation map và thay thế text khi game gọi các hàm được chỉ định.

## MCP Server — cho AI agent (Claude, opencode, Hermes…)

na-hook có sẵn **MCP server** (stdio, zero dependency) — mọi AI agent nói được Model Context Protocol đều điều khiển na-hook trực tiếp: quét game → nhận profile + gợi ý → spawn/hook → đọc capture. Người dùng chỉ cần nói với AI bằng ngôn ngữ tự nhiên.

```bash
na-hook mcp                    # chạy MCP server (stdio)
# hoặc: node bin/na-hook-mcp.js
# env NA_HOOK_DIR = thư mục game mặc định
```

### Cấu hình cho client

**Claude Desktop / Claude Code** (`claude_desktop_config.json` hoặc `.mcp.json`):
```json
{ "mcpServers": { "na-hook": { "command": "na-hook", "args": ["mcp"] } } }
```
(Claude Code CLI: `claude mcp add na-hook -- na-hook mcp` — nếu chưa cài global thì dùng `"command": "node", "args": ["<đường-dẫn>/bin/na-hook-mcp.js"]`)

**opencode** (`.opencode/opencode.json`):
```json
{ "mcp": { "na-hook": { "type": "local", "command": ["na-hook", "mcp"], "enabled": true } } }
```

**Hermes / client MCP khác**: mọi client hỗ trợ transport **stdio** đều dùng cùng cấu hình `command + args` ở trên.

### Tools (19)
| Tool | Ý nghĩa |
|---|---|
| `game_profile` {dir?} | **Bắt đầu bằng tool này** — hồ sơ game đầy đủ + gợi ý lệnh |
| `scan` {dir?} | Nhận diện engine/runtime/arch nhanh |
| `list_files` {subdir?} | File theo size (tìm file data) |
| `pe_info` {file} | PE header + import table (highlight `lua_*`, `mono*`) |
| `extract_strings` {file, minlen?} | Trích chuỗi ASCII/UTF16 từ file bất kỳ |
| `frida_attach` {target} | Attach vào process đang chạy |
| `frida_spawn` {exe, args?} | Chạy game với Frida inject (tạm dừng) |
| `frida_resume` {} | Chạy tiếp sau spawn + hook |
| `list_modules` {} | Module đã load của process |
| `load_hook` {target} | Nạp hook: lua / unity_mono / unreal / godot / generic / auto |
| `hook_exports` {names, arg?, enc?} | Hook export tùy ý theo tên |
| `get_captures` {limit?} | Xem chuỗi đã bắt được |
| `search_captures` {pattern} | Tìm trong capture (regex/substring) |
| `dump_captures` {out_file} | Xuất TSV `fn⇥text` ra file |
| **`translate_get_info`** {translation_file} | Đọc file dịch, xem số lượng entry mà chưa inject |
| **`translate_inject`** {translation_file, encoding?} | Inject translations vào game đang chạy (utf8/utf16) |
| **`dll_proxy_generate`** {functions, translation_file?} | Tạo C++ DLL proxy để intercept string functions |
| **`dll_proxy_save`** {cpp_source, output_path, create_build_script?} | Lưu C++ source + tạo build script |
| **`translate_list_hooks`** {} | Liệt kê tất cả hook có sẵn (bao gồm translation hooks) |

> Ví dụ hội thoại: *"Quét giúp tôi game ở D:\Games\R1999 và bắt text tiếng Anh của nó"* → AI tự gọi `game_profile` → đọc advice → `frida_spawn` → `load_hook lua` → `frida_resume` → sau đó `get_captures`/`dump_captures`.
>
> Ví dụ dịch game: *"Dịch game này sang tiếng Việt"* → AI gọi `game_profile` → `frida_spawn` → `load_hook lua` → `frida_resume` → `get_captures` → dùng AI dịch → `translate_inject {translation_file}`.

## Cấu trúc
```
bin/na-hook.js        # entry (shebang) - lệnh `na-hook`
src/cli.js             # REPL + lệnh /...
src/detect.js          # nhận diện engine/runtime/arch
src/pe.js              # PE header, string, import table
src/frida-ctrl.js      # attach/spawn/hook/buffer + injectFromMap()
src/mcp-server.js      # MCP server (stdio) cho AI agent (19 tools)
src/translate.js       # Translation I/O: createMap, loadMap, formatPairs
src/dll-proxy-gen.js   # C++ DLL proxy generator (intercept string functions)
src/hooks/{lua,unity_mono,unreal,godot,generic}.js   # agent scripts (Frida)
src/hooks/tag_detect.js              # Phát hiện tag engine ($C#, %%...)
src/hooks/inject_text.js             # Inject translations runtime (UTF-8/UTF-16)
```

## Lưu ý an toàn & giới hạn
- **IL2CPP**: không export `mono_*` → bắt ít; AssetRipper chắc chắn hơn.
- **Anti-cheat online** (EAC/BattlEye/Vanguard): inject có thể bị chặn/ban — chỉ dùng cho game offline/single-player.
- Chỉ **đọc/ghi log trong RAM**, không sửa file game trên đĩa.

## License
- **na-hook**: MIT (xem `LICENSE`)
- **Thư viện bên thứ ba**: xem [`THIRD-PARTY.md`](THIRD-PARTY.md). Lưu ý quan trọng: **Frida** là *LGPL-2.0 WITH WxWindows-exception-3.1* (dual: commercial) — na-hook chỉ **nạp nó ở runtime qua npm, không sửa đổi, không phân phối lại**, nên code MIT của na-hook không bị ảnh hưởng bởi copyleft.

## Cài đặt (Install) — không cần giữ thư mục code

One-liner kiểu `iex (irm …)` chỉ chạy được khi package được **host ở một URL công khai**.
Có 2 cách, cả hai đều cho lệnh `na-hook` dùng toàn cục (không cần folder):

### Cách A — Publish lên npm (khuyến nghị, gọn nhất)

**Người dùng cuối** cài bằng:
```powershell
npm install -g na-hook     # ra lệnh `na-hook` toàn cục, tự kèm frida
npm update -g na-hook      # cập nhật sau này
```

**Maintainer — phát hành bản mới:**

```bash
# 1. Sửa code trên main, push lên GitHub
git add . && git commit -m "feat: ..." && git push origin main

# 2. Tag version mới (semver: v0.4.0, v0.5.0, v1.0.0…)
git tag v0.4.0
git push origin v0.4.0

# → GitHub Actions tự chạy:
#    - Build na-hook.zip + tạo GitHub Release
#    - Bump package.json version từ tag
#    - Publish lên npm qua OIDC Trusted Publishing (không cần token)
```

> **Workflow:** [`.github/workflows/release.yml`](.github/workflows/release.yml) — push tag `v*.*.*` trigger tự động publish. Không cần cài đặt secret `NPM_TOKEN`, dùng GitHub OIDC + npm Trusted Publishing (native, bảo mật hơn).

### Cách B — GitHub Releases + script cài (đúng kiểu iex/irm bạn hỏi)
1. Push repo [`ngocanh0202/na-hook`](https://github.com/ngocanh0202/na-hook) lên GitHub.
2. Tạo **Release**, đính kèm file `na-hook.zip`.
3. Chạy:
```powershell
iex (irm https://raw.githubusercontent.com/ngocanh0202/na-hook/main/install.ps1)
```
(macOS/Linux: `curl -fsSL https://raw.githubusercontent.com/ngocanh0202/na-hook/main/install.sh | bash`)

> Script tự tải zip mới nhất từ Release, cài vào thư mục riêng (`%LOCALAPPDATA%\na-hook`, tự kèm frida) và tạo lệnh `na-hook` toàn cục. Chạy lại script = cập nhật.
