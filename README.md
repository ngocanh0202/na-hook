# na-hook — Game Translation Toolkit (npm / npx)

CLI + MCP server cho **dịch game Windows** (offline/single-player). Hỗ trợ đa engine, đa runtime, pipeline dịch hoàn chỉnh từ quét game → bắt text → dịch bảo toàn tag → inject runtime. Không sửa file game gốc.

- **Nhận diện engine/runtime** (Unity/Unreal/Godot/Electron, Lua/Mono/IL2CPP/V8, 32/64-bit)
- **Phân tích tĩnh** (PE header, import/export table, trích chuỗi từ file data)
- **Hook động qua Frida** (Lua / Unity-Mono chạy ổn; Unreal / Godot / generic ở mức thử nghiệm; export tùy ý)
- **Bắt & lưu chuỗi text runtime** → search / dump TSV → `translations.json` (merge, không mất bản dịch cũ) / CSV / PO
- **Kiểm tra bản dịch**: placeholder (`{0}`, `%s`…) sai là lỗi, tag markup/độ dài là cảnh báo
- **Inject runtime (Frida)**: thay text khi game chạy, vẫn tiếp tục bắt chuỗi chưa dịch
- **DLL Proxy** (không cần Frida khi chơi): sinh project C++ bọc `lua51.dll` / `mono-2.0-bdwgc.dll`, forward mọi export, kèm build/install/uninstall
- **MCP Server** (stdio, 21 tools): AI agent (Claude, opencode, Hermes…) điều khiển toàn bộ quy trình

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

> `frida` là dependency nên tự được cài theo. Nếu thiếu, REPL sẽ **hỏi** trước khi cài (không tự cài khi chạy qua pipe/MCP; tắt hẳn bằng `NA_HOOK_NO_AUTOINSTALL=1`). Muốn bảng import trong `/pe`, thêm: `npm i -g pe-library`.

### Hai kiểu gọi

| Lệnh | Ý nghĩa |
|---|---|
| `na-hook` | Trỏ vào **thư mục hiện tại** (nơi bạn đang đứng) |
| `na-hook run "C:\Games\Reverse 1999"` | Trỏ vào **thư mục khác** |
| `na-hook "C:\Games\Reverse 1999"` | Tương đương `run` (positional) |
| `na-hook mcp` | Chạy **MCP server** (stdio) cho AI agent |

Mở app sẽ tự `/scan` thư mục đó, in engine/arch/runtime, rồi vào REPL:

```
fg> /help
```

---

## Lệnh trong REPL (`/ <command>`)

### Phân tích tĩnh (không cần chạy game, không cần Frida)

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
| `/hook <lua\|unity_mono\|unreal\|godot\|generic\|tag_detect\|auto>` | Nạp hook capture (thay hook capture cũ, không ảnh hưởng bản dịch đang inject) |
| `/hook_exports <n1,n2,...> [--arg N] [--enc ansi\|utf16]` | Hook export tùy ý theo tên (điểm mở rộng). `--arg` đếm từ 0. `--enc ansi` thực chất đọc **UTF-8** (đúng với ASCII; text theo code page Windows như CP1252/CP1258 có dấu sẽ bị lỗi) — hàm `*W` dùng `utf16` |
| `/list_hooks` | Liệt kê tất cả hook scripts có sẵn |

### Dịch (translation workflow)

| Lệnh | Ý nghĩa |
|---|---|
| `/export <file> [--from captures\|untranslated\|<tr.json>] [--lang vi]` | `.json`: tạo/mở rộng file dịch (**merge**, giữ nguyên `value` đã dịch). `.csv` / `.po`: cho người dịch. `.tsv`: định dạng DLL proxy (cần `--from <tr.json>`) |
| `/validate <tr.json>` | Kiểm tra placeholder/tag, key trùng, tiến độ dịch |
| `/inject <tr.json> [utf8\|utf16]` | Validate rồi inject (Frida). Hook capture vẫn chạy song song |
| `/translate <tr.json>` | = `/inject <file> utf8` |
| `/untranslated [n]` | Chuỗi game đã hiển thị trong lúc inject nhưng chưa có bản dịch |
| `/fonts [dir]` | Kiểm tra font .ttf/.otf/.ttc của game có đủ 134 chữ cái tiếng Việt không |
| `/proxy_scan [dir]` | Tìm DLL có thể bọc proxy (export `lua_tolstring`, `mono_string_new*`…) |
| `/dll_proxy <game.dll> [--fns a,b] [--tr tr.json] [--out dir]` | Sinh project DLL proxy |

> Đường dẫn có dấu cách: đặt trong ngoặc kép, ví dụ `/inject "D:\Games\Reverse 1999\translations.json"`.

### Xuất dữ liệu / tìm kiếm

| Lệnh | Ý nghĩa |
|---|---|
| `/log [n]` | Xem n chuỗi bắt được gần nhất |
| `/search <pattern>` | Tìm trong dữ liệu đã bắt (regex/substring) |
| `/dump <out.txt>` | Xuất ra TSV: `fn \t text` |
| `/events [n]` | Log info/error của hook |

`/help` · `/quit`

---

## Quy trình dịch game (translation workflow)

### Bước 1 — Quét & tạo hồ sơ game
```bash
na-hook profile "C:\Games\X" --json     # JSON thuần (cho AI)
```
`main_exe` được chấm điểm (Unity `<Tên>.exe` cạnh `<Tên>_Data`, Unreal `*-Shipping.exe`, loại crash handler / installer / redist); `exe_candidates` liệt kê các lựa chọn kèm lý do, và profile ghi chú khi không chắc chắn.

### Bước 2 — Spawn + hook để bắt chuỗi
```bash
fg> /spawn Game.exe
fg> /hook lua            # hoặc unity_mono / auto; /hook tag_detect = bắt kèm phân loại tag
fg> /resume
    ...chơi qua menu, hội thoại, mô tả vật phẩm...
fg> /log 50
```

### Bước 3 — Xuất file dịch
```bash
fg> /export translations.json --lang vi
```
Mỗi entry: `{ "key": "Score: %d", "value": "", "tags": ["%d"], "source_fn": "lua_tolstring" }`.
Chạy lại `/export translations.json` bao nhiêu lần cũng được: chuỗi mới được thêm vào cuối, `value` đã dịch giữ nguyên.

### Bước 4 — Dịch (AI hoặc người) + kiểm tra
Điền `value`, **giữ nguyên mọi tag/placeholder** có trong `key`:
```json
{ "strings": [
  { "key": "The clock has stopped.", "value": "Đồng hồ đã dừng lại." },
  { "key": "Score: %d", "value": "Điểm: %d" },
  { "key": "[color=red]Warning[/color]", "value": "[color=red]Cảnh báo[/color]" },
  { "key": "<b>{0}</b> joined", "value": "<b>{0}</b> đã tham gia" }
]}
```
```bash
fg> /validate translations.json
```
Với AI agent qua MCP: vòng `translation_batch` → dịch → `translation_apply` (glossary nằm trong `translations.json`, mục `glossary`). Entry sai placeholder bị từ chối, agent gửi lại riêng các entry đó.
Token được kiểm tra: `{0}` `{0:N0}` `{name}`, printf (`%s` `%d` `%.2f` `%1$s` `%%`), `\n` `\t`, BBCode (`[b]`, `[color=…]`, `[/color]`), rich text/HTML (`<color=…>`, `</size>`, `<br/>`, Unreal `</>`).
Thiếu/thừa placeholder = **lỗi** (có thể làm game crash khi format); tag markup, xuống dòng, bản dịch quá dài = cảnh báo.

**Chuỗi động**: key có placeholder là *template*. `"Score: %d" → "Điểm: %d"` sẽ dịch luôn `Score: 120` → `Điểm: 120`; `"{0} joined {1}"` khớp `Alice joined Team 2`. Hỗ trợ `%d %i %u %x %f %s %c`, `%1$s` (vị trí), `%%`, `{0}`, `{name}`. Khớp chính xác được ưu tiên trước template.

### Bước 5 — Inject runtime (Frida)
```bash
fg> /inject translations.json
fg> /untranslated              # chuỗi mới gặp nhưng chưa dịch
fg> /export translations.json --from untranslated
    ...dịch tiếp → /inject translations.json (nạp lại)...
```
Hook inject: `lua_tolstring` (cập nhật cả `*len`), `mono_string_new`, `mono_string_new_len`, `DrawTextW` / `TextOutW` / `ExtTextOutW` (bản `*A` chỉ nhận bản dịch thuần ASCII).

### Bước 6 — Kiểm tra trong game
- Chữ hiện ô vuông → font không có glyph tiếng Việt. Chạy `/fonts` (MCP `font_check`): liệt kê font thiếu chữ nào và cách thay theo engine. na-hook không tự sửa font.
- Tràn khung UI → rút gọn bản dịch (xem cảnh báo của `/validate`).

### Xuất cho team / cộng đồng
```bash
fg> /export translations.csv --from translations.json     # Excel / Google Sheets (UTF-8 BOM)
fg> /export translations.po --from translations.json --lang vi   # Crowdin / Weblate / POEditor
```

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

---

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

---

## Engine & Hook hỗ trợ

| Engine / Runtime | Hook capture | Inject (Frida) | DLL proxy | Ghi chú |
|---|---|---|---|---|
| **Lua** (DLL riêng: `lua51.dll`, `xlua.dll`, `tolua.dll`…) | `/hook lua` | ✅ `lua_tolstring` | ✅ `lua_tolstring`, `luaL_checklstring` | Lua link tĩnh vào exe: không có export → dùng `/hook_exports` hoặc file data |
| **Unity Mono** | `/hook unity_mono` | ✅ `mono_string_new*` | ✅ `mono-2.0-bdwgc.dll` | Chỉ bắt chuỗi tạo qua API native; text trong asset nên dịch ở tầng file (vd. XUnity.AutoTranslator) |
| **Unity IL2CPP** | ✖ | ✖ | ✖ | Dùng AssetRipper / XUnity.AutoTranslator; na-hook chỉ xác nhận IL2CPP |
| **Unreal** | `/hook unreal` (thử nghiệm) | ✖ | ✖ | Game shipping thường không export `FString`; nên dùng `.locres` / UE4SS |
| **Godot** | `/hook godot` (thử nghiệm) | ✖ | ✖ | Nên dùng file dịch `.translation` / CSV trong `.pck` |
| **Native / GDI** | `/hook generic`, `/hook_exports` | ✅ `DrawTextW`/`TextOutW`/`ExtTextOutW` | ✖ | |
| **RPG Maker MV/MZ** | ✖ | ✖ | ✖ | Dịch thẳng `data/*.json` (giữ mã `\C[n]`, `\N[n]` — `/validate` kiểm tra) |
| **RPG Maker XP/VX/Ace**, **Ren'Py**, **Kirikiri** | ✖ | ✖ | ✖ | Dùng tool riêng (Translator++, Ren'Py `tl/`, patch.xp3) |

`/profile` (MCP `game_profile`) trả thêm `routes`: hướng dịch khuyến nghị cho từng engine phát hiện được (dịch file, tool cộng đồng, Frida, DLL proxy) kèm các bước, và `fonts`: tóm tắt độ phủ tiếng Việt của font.

### DLL Proxy (không cần Frida khi chơi)

```bash
fg> /proxy_scan                                   # DLL nào bọc được?
fg> /dll_proxy lua51.dll --tr translations.json   # sinh project vào <thư mục DLL>\na-hook-proxy\
```
Project gồm `lua51_proxy.cpp`, `lua51.def` (forward **mọi** export sang `lua51_orig.dll`, giữ nguyên ordinal), `build.bat` (MSVC hoặc MinGW-w64, đúng 32/64-bit), `install.bat`, `uninstall.bat`, `na-hook-translations.tsv`.

1. `build.bat` → `lua51.dll` (proxy)
2. `install.bat` → đổi tên DLL gốc thành `lua51_orig.dll`, chép proxy + bản dịch vào thư mục game
3. Chạy game bình thường, xem `na-hook-proxy.log` trong thư mục game
4. Cập nhật bản dịch: `/export na-hook-translations.tsv --from translations.json` rồi chép đè cạnh DLL
5. Gỡ: `uninstall.bat`

Proxy cũng khớp **template** cho chuỗi động (`Score: %d` → `Score: 120`), cùng luật với Frida inject (bộ khớp C++ được test đối chiếu với bản JS). Giới hạn: chỉ chặn được lời gọi **đi qua ranh giới DLL** (từ exe/DLL khác); lời gọi nội bộ trong DLL gốc không bị chặn. Proxy **có sửa thư mục game** (đổi tên 1 DLL, gỡ được); cập nhật game / "verify files" sẽ khôi phục DLL gốc.

---

## MCP Server — cho AI agent (Claude, opencode, Hermes, Cursor…)

na-hook có sẵn **MCP server** (stdio, zero dependency) — mọi AI agent nói được Model Context Protocol đều điều khiển na-hook trực tiếp: quét game → nhận profile + gợi ý → spawn/hook → đọc capture → inject dịch. Người dùng chỉ cần nói với AI bằng ngôn ngữ tự nhiên.

```bash
na-hook mcp                    # chạy MCP server (stdio)
# hoặc: node bin/na-hook-mcp.js
# env NA_HOOK_DIR = thư mục game mặc định
```

### Cấu hình cho client

Tự động (khuyến nghị):
```bash
na-hook mcp-config                    # chọn agent đã cài (opencode / Claude Code / Claude Desktop / Cursor)
na-hook mcp-config --agent cursor     # không hỏi
na-hook mcp-config --print            # chỉ in đoạn JSON để tự dán
na-hook mcp-config --cmd node "D:\tools\na-hook\bin\na-hook-mcp.js"
```
Mặc định lệnh được ghi là `node <đường dẫn tuyệt đối tới bin/na-hook-mcp.js>` (chạy được cả khi client không tìm thấy shim `na-hook.cmd`). File config cũ được backup thành `*.na-hook.bak`; file không phải JSON thuần (có comment / JSONC) sẽ **không bị sửa**, na-hook chỉ in đoạn cần dán.

Thủ công:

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

### Tools (24)

| Tool | Ý nghĩa |
|---|---|
| `game_profile` {dir?} | **Bắt đầu bằng tool này** — hồ sơ game + gợi ý bước tiếp theo |
| `scan` {dir?} | Nhận diện engine/runtime/arch nhanh |
| `list_files` {subdir?} | File theo size (tìm file data) |
| `pe_info` {file} | PE header + import table (highlight `lua_*`, `mono*`) |
| `extract_strings` {file, minlen?} | Trích chuỗi ASCII/UTF16 từ file bất kỳ |
| `frida_attach` {target} | Attach vào process đang chạy |
| `frida_spawn` {exe, args?} | Chạy game với Frida (tạm dừng) |
| `frida_resume` {} | Chạy tiếp sau spawn + hook |
| `list_modules` {} | Module đã load |
| `load_hook` {target} | Hook capture: `lua` / `unity_mono` / `unreal` / `godot` / `generic` / `tag_detect` / `auto` |
| `hook_exports` {names, arg?, enc?} | Hook export tùy ý theo tên |
| `get_captures` {limit?, source?} | Chuỗi đã bắt; `source: "untranslated"` = chuỗi chưa có bản dịch khi đang inject |
| `search_captures` {pattern} | Tìm trong capture (regex/substring) |
| `dump_captures` {out_file} | Xuất TSV thô `fn⇥text` |
| `export_translations` {out_file, source?, format?, language?} | Tạo/merge `translations.json`, hoặc xuất CSV / PO / proxy TSV |
| `validate_translations` {translation_file} | Kiểm tra placeholder/tag + tiến độ (lỗi → `isError`) |
| `translation_batch` {translation_file, limit?, offset?, only?} | Lô entry cần dịch (JSON) kèm ngữ cảnh câu trước/sau, tag bắt buộc, thuật ngữ glossary, gợi ý độ dài |
| `translation_apply` {translation_file, entries, glossary?} | Ghi bản dịch vào file (client không ghi file được vẫn dùng được); entry sai placeholder bị **từ chối** và báo lại; glossary được lưu trong file và kiểm tra trên mọi entry |
| `translate_get_info` {translation_file} | Alias của `validate_translations` |
| `translate_inject` {translation_file} | Validate + inject (Frida); gọi lại để nạp bản dịch mới |
| `translate_list_hooks` {} | Liệt kê hook capture |
| `font_check` {dir?} | Độ phủ chữ tiếng Việt của font trong thư mục game |
| `dll_proxy_scan` {dir?} | Tìm DLL bọc proxy được |
| `dll_proxy_generate` {original_dll, functions?, translation_file?, out_dir?} | Sinh project DLL proxy (cpp/def/build/install/uninstall/tsv) |

Tool lỗi (chưa attach, file sai, validate fail…) trả `isError: true` để agent biết dừng lại.

> **Ví dụ hội thoại**: *"Dịch game ở D:\Games\R1999 sang tiếng Việt"* → AI gọi `game_profile` → `frida_spawn` → `load_hook lua` → `frida_resume` → **nhờ bạn chơi qua nội dung** → `get_captures` → `export_translations {out_file:"translations.json", language:"vi"}` → dịch theo lô, sửa `value` → `validate_translations` → `translate_inject` → bạn kiểm tra trong game → `get_captures {source:"untranslated"}` → `export_translations {source:"untranslated"}` → lặp lại.
>
> **Ví dụ DLL Proxy**: *"Làm bản dịch cài được, không cần Frida"* → `dll_proxy_scan` → `dll_proxy_generate {original_dll:"lua51.dll", translation_file:"translations.json"}` → bạn chạy `build.bat` rồi `install.bat`.

---

## Cấu trúc project

```
bin/na-hook.js            # entry (shebang) - lệnh `na-hook`
bin/na-hook-mcp.js        # entry MCP server - lệnh `na-hook mcp`
src/cli.js                # REPL + lệnh /...
src/detect.js             # nhận diện engine/runtime/arch
src/pe.js                 # PE header, string, import table, export table (getExports)
src/frida-ctrl.js         # attach/spawn, 2 script slot (capture + inject), injectFromMap()
src/mcp-server.js         # MCP server (stdio) cho AI agent (21 tools)
src/translate.js          # Translation I/O: export JSON(merge)/CSV/PO/proxy TSV, validate, tag extraction
src/dll-proxy-gen.js      # DLL proxy project generator (forward exports + intercept lua/mono text)
src/proxy-template-match.cpp  # C++ template matcher nhúng vào proxy
src/template-match.js     # Template matcher (Frida inject + test)
src/fonts.js              # Đọc cmap TTF/OTF/TTC, kiểm tra chữ tiếng Việt
src/routes.js             # Gợi ý hướng dịch theo engine (file, tool cộng đồng, Frida, proxy)
src/autocomplete.js       # Tab completion cho REPL
src/hooks/
  generic.js              # Hook export ứng viên chung (*string*, *localiz*…)
  lua.js                  # Hook Lua C API (tolstring, tostring, checklstring…)
  unity_mono.js           # Hook Unity Mono (mono_string_new, mono_string_new_len…)
  unreal.js               # Hook Unreal FString/FText (thử nghiệm)
  godot.js                # Hook Godot exports (thử nghiệm)
  tag_detect.js           # Capture + phân loại tag ({0}, %d, \n, [color=], <size=>…)
  inject_text.js          # Inject translations runtime — dùng cho /inject & translate_inject
test/                     # smoke, translate, inject (Frida giả lập), workflow (+ MCP end-to-end), proxy-cpp (C++ vs JS), fixtures/lua51.dll
```

---

## Lưu ý an toàn & giới hạn

- **IL2CPP**: không export `mono_*` → bắt ít; AssetRipper chắc chắn hơn.
- **Anti-cheat online** (EAC/BattlEye/Vanguard): inject có thể bị chặn/ban — **chỉ dùng cho game offline/single-player**.
- Frida: chỉ thay đổi trong RAM, không sửa file game trên đĩa.
- DLL Proxy: cần biên dịch C++ (MSVC/MinGW). Có **đổi tên 1 DLL trong thư mục game** (gỡ bằng `uninstall.bat`).
- Font: nếu font của game không có dấu tiếng Việt, chữ sẽ thành ô vuông — cần mod font riêng.

---

## License

- **na-hook**: MIT (xem `LICENSE`)
- **Thư viện bên thứ ba**: xem [`THIRD-PARTY.md`](THIRD-PARTY.md). Lưu ý quan trọng: **Frida** là *LGPL-2.0 WITH WxWindows-exception-3.1* (dual: commercial) — na-hook chỉ **nạp nó ở runtime qua npm, không sửa đổi, không phân phối lại**, nên code MIT của na-hook không bị ảnh hưởng bởi copyleft.

---

## Cài đặt (Install) — không cần giữ thư mục code

One-liner kiểu `iex (irm …)` chỉ chạy được khi package được **host ở một URL công khai**. Có 2 cách, cả hai đều cho lệnh `na-hook` dùng toàn cục (không cần folder):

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