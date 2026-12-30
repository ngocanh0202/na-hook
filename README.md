# na-hook — Việt hóa NIKKE PC và game offline trên Windows

na-hook là công cụ (CLI + MCP cho AI agent) để **đưa tiếng Việt vào game**. Trọng tâm là **GODDESS OF VICTORY: NIKKE bản PC**: trích xuất bảng chữ, dịch, cài thẳng vào game và gỡ ra được. Cùng quy trình đó dùng cho game offline làm bằng RPG Maker MV/MZ, Ren'Py, Unity và Unreal.

| Game | Tình trạng |
|---|---|
| **NIKKE PC** | ✅ **Hỗ trợ chính.** Đã thấy cốt truyện chính tiếng Việt trong game (27/12/2026). Có rủi ro khóa tài khoản. → [Việt hóa NIKKE](#việt-hóa-nikke-pc) |
| **Game offline**: RPG Maker MV/MZ, Ren'Py, Unity, Unreal | 🧪 Dùng được, tùy từng game; luôn thử trên bản sao. → [Game offline làm được tới đâu](#game-offline-làm-được-tới-đâu) |
| **Reverse:1999 PC** | ⏸️ **Tạm dừng.** Code vẫn còn nhưng không được phát triển hay kiểm tra với bản game mới. → [Chi tiết](#reverse1999-pc-global-tạm-dừng) |
| Game online khác | ❌ Không hỗ trợ |

Nguyên tắc: **trích xuất chữ từ file game trước** (đầy đủ, lặp lại được, không đụng vào tiến trình game). Frida chỉ là phương án cuối. Bản dịch nằm trong thư mục dự án riêng; na-hook không ghi vào thư mục game, trừ khi bạn chạy `nikke apply` / `nikke restore`. Với game offline, kết quả là **một file `.exe` cài đặt bản dịch**, gỡ được và không phải launcher.

**Mục lục**

- [Việt hóa NIKKE PC](#việt-hóa-nikke-pc)
- [Game offline làm được tới đâu](#game-offline-làm-được-tới-đâu)
- [Bắt đầu nhanh](#bắt-đầu-nhanh)
  - [1. Cài đặt](#1-cài-đặt) · [2. Kết nối AI agent](#2-kết-nối-ai-agent) · [3. Tạo dự án cho game](#3-tạo-dự-án-cho-game) ([xem mọi dự án: `na-hook ui`](#xem-mọi-dự-án-trong-terminal-na-hook-ui)) · [4. Giao việc cho agent](#4-giao-việc-cho-agent) · [5. Xem và sửa bản dịch](#5-xem-và-sửa-bản-dịch) · [6. Đóng gói bộ cài cho người chơi](#6-đóng-gói-bộ-cài-cho-người-chơi)
- [Dùng CLI không cần agent](#dùng-cli-không-cần-agent)
- [Bộ cài EXE thử nghiệm](#bộ-cài-exe-thử-nghiệm-cho-từng-game) · [Reverse:1999 (tạm dừng)](#reverse1999-pc-global-tạm-dừng)
- [Engine hỗ trợ](#engine-hỗ-trợ)
- [Khi trích xuất offline không được: dịch lúc chạy bằng Frida](#khi-trích-xuất-offline-không-được-dịch-lúc-chạy-bằng-frida)
- [Tham khảo](#tham-khảo): [tính năng](#tính-năng) · [lệnh REPL](#lệnh-trong-repl--command) · [MCP server](#mcp-server) · [định dạng bản dịch](#định-dạng-bản-dịch-và-placeholder)
- [Lưu ý an toàn & giới hạn](#lưu-ý-an-toàn--giới-hạn)
- [Cho người phát triển](#cho-người-phát-triển)
- [License](#license)

---

## Việt hóa NIKKE PC

> **Rủi ro khóa tài khoản.** NIKKE là game online có chống gian lận (ACE). na-hook thay `sqlite3.dll` của game; việc này có thể vi phạm điều khoản và khiến tài khoản bị khóa, kể cả khi game đang chạy bình thường. na-hook không che giấu việc này. Hãy thử bằng tài khoản phụ trước. Vì lý do đó lệnh cài bắt buộc có `--accept-ban-risk`.

**Cần có:** Windows, NIKKE PC đã tải xong dữ liệu, Node.js **22.13+**, và na-hook **0.12.0 trở lên**. Phần Python chỉ cần chuẩn bị một lần:

```powershell
na-hook nikke setup
```

Lệnh này dùng Python 3.11+ có sẵn PyCryptodome nếu tìm thấy; nếu không, nó tạo môi trường riêng ở `~\.na-hook\python` (qua `uv` hoặc Python 3.11+ đang có), không đụng tới Python của máy. Muốn tự chỉ định Python: đặt `NA_HOOK_PYTHON`.

**1. Tạo dự án và lấy chữ** (chỉ đọc game):

```powershell
mkdir 'D:\VietHoa\Nikke'; cd 'D:\VietHoa\Nikke'
na-hook project init --game 'D:\Nikke\NIKKE\game'     # thư mục chứa nikke.exe
na-hook nikke extract .
na-hook nikke import . Locale_MainScenario Locale_System
```

| Bảng | Nội dung |
|---|---|
| `Locale_MainScenario` | Cốt truyện chính |
| `Locale_SubScenario` | Cốt truyện phụ (rất dài) |
| `Locale_System` | Nút, menu, thông báo |
| `Locale_Character` | Lời thoại tương tác nhân vật |

`import . --all` nhập mọi bảng.

**2. Dịch:** nhờ agent ("dịch project NIKKE này sang tiếng Việt", skill `game-nikke`), tự sửa bằng `na-hook translate edit --project .`, hoặc [dịch máy Hy-MT](#dịch-bằng-ai-hoặc-dịch-máy-hy-mt) rồi rà lại. na-hook không kèm bản dịch sẵn.

**3. Kiểm tra rồi cài.** Thoát game **và** launcher trước khi cài:

```powershell
na-hook nikke check . --all                      # không ghi vào game; liệt kê câu bị giữ lại vì sai thẻ, biến
na-hook nikke apply . --all --accept-ban-risk
```

**4. Mở game, chọn ngôn ngữ tiếng Anh.** Câu đã dịch hiện tiếng Việt, câu chưa dịch vẫn là tiếng Anh. Dịch thêm thì chạy lại `apply`.

**Gỡ:** thoát game và launcher, rồi `na-hook nikke restore .` để trả lại `sqlite3.dll` gốc và xóa các bảng đã dịch.

**5. Đóng gói cho người khác, một lệnh** (trong thư mục dự án; ở chỗ khác thì thêm đường dẫn dự án):

```powershell
na-hook nikke package
```

Ra file `release\NIKKE-Viet-hoa-<ngày>.exe`. Qua agent (MCP): nói "đóng gói bản Việt hóa", agent gọi `release_package`. Người chơi chỉ cần chạy file này, không cần Node.js hay Python. Lệnh lấy mọi câu đã dịch trong dự án, câu chưa dịch giữ tiếng Anh, và không đổi gì trong game của bạn.

- Bộ cài chỉ chạy với đúng phiên bản dữ liệu game lúc đóng gói. Game cập nhật thì `extract`, `import`, dịch phần mới rồi đóng gói lại.
- Người chơi cài bản mới đè lên bản cũ được: EXE mới tự gỡ bản cũ, trả lại file gốc rồi cài. Bản cũ do EXE đóng gói trước khi có tính năng này thì phải gỡ bằng chính EXE cũ một lần.
- File chứa DLL và bảng chữ của game; cân nhắc bản quyền trước khi đăng công khai. Rủi ro khóa tài khoản áp dụng cho mọi người cài, bộ cài có hỏi trước.

**Khi cần xem lại**

- **Game có đọc bản dịch không?** Mỗi lần mở game, `%LOCALAPPDATA%\na-hook\nikke-proxy.log` được ghi mới; dòng `opened <mã>` nghĩa là game đã mở một bảng tiếng Việt. `nikke check` báo điều này ở `proxy.last_run`. Bảng chỉ được mở khi game cần tới nó.
- **Sau khi game cập nhật**, bảng nào đổi sẽ tự về tiếng Anh. Chạy lại `extract`, `import`, dịch phần mới rồi `apply`. Nếu na-hook báo game có `sqlite3.dll` khác thì cần cập nhật na-hook.
- **Từng cài bằng na-hook 0.11.19 trở về trước** (game báo `database disk image is malformed`): chạy `na-hook nikke restore .` một lần trước, hoặc để game tự Repair.

**Cách hoạt động.** Các bảng của NIKKE có chữ ký, sửa bảng nào game từ chối bảng đó ([`docs/nikke-catalog-probe.md`](docs/nikke-catalog-probe.md)). `apply` không sửa chúng: nó đặt một `sqlite3.dll` trung gian (mã nguồn ở `src/games/nikke/proxy`) để mở bản sao đã dịch của từng bảng, và chuyển mọi việc khác cho DLL gốc, được giữ lại với tên `sqlite3_orig.dll`.

---

## Game offline làm được tới đâu

Đánh giá ngày 27/12/2026. "Dữ liệu thật" là chạy phần đọc và ghi trên file của game hoặc công cụ thật; **chưa engine nào được mở game lên để nhìn chữ** trong lần đánh giá này.

| Engine | Khả năng | Đã kiểm tra | Chưa dịch được |
|---|---|---|---|
| **RPG Maker MV/MZ** | **Cao**, nên bắt đầu từ đây | 4 game mã nguồn mở (3 MV, 1 MZ): 1.553/1.553 dòng đọc được đều ghi lại đúng | Chữ do plugin hiển thị (lệnh plugin, `js/plugins.js`), chữ trong lệnh Script, chữ vẽ trong ảnh; dữ liệu bị mã hóa |
| **Ren'Py** | **Cao** | Kịch bản `.rpy` của game mẫu chính thức *The Question*: 195 dòng, không lỗi. `.rpyc` / `.rpa` mới qua test giả lập | Chữ ghép trong code Python, chữ trong ảnh |
| **Unity** | **Trung bình**, tùy game | File asset của 2 game Unity: đọc, ghi và mở lại được TextAsset. MonoBehaviour mới qua test giả lập | Chữ tạo trong code (cần DLL proxy), bundle mã hóa, catalog Addressables nhị phân, thay font. MonoBehaviour cần dựng được type tree từ file game |
| **Unreal 4/5** | **Trung bình** | Đóng và mở pak V8B, V11 bằng `repak` thật với `.locres` tự tạo. Pak mã hóa mới qua test giả lập | Chữ không nằm trong `.locres`, pak kiểm tra chữ ký, thay font. Pak mã hóa cần khóa AES |
| **Lua, Native/GDI** | Thấp | Test giả lập | Chỉ bắt được chữ lúc chạy, cần Frida hoặc DLL proxy |
| **Godot, RPG Maker XP/VX/Ace, Kirikiri** | Chưa có bộ dựng bản vá | – | Dùng tool riêng của engine |

Trước khi dịch cả game, hãy thử nhỏ trên **bản sao**: trích xuất, dịch vài chục câu ở đầu game, dựng bản vá, mở game xem chữ có hiện và có đủ dấu không. Bước này cho biết sớm game có thiếu font, giấu chữ trong code hay từ chối file đã đổi. Quy trình đầy đủ ở [Bắt đầu nhanh](#bắt-đầu-nhanh), chi tiết từng engine ở [Engine hỗ trợ](#engine-hỗ-trợ).

---

## Bắt đầu nhanh

Quy trình chung cho game offline. Với NIKKE, làm theo [mục riêng ở trên](#việt-hóa-nikke-pc); bước 1, 2 và 5 giống nhau.

| Bước | Làm gì | Lệnh |
|---|---|---|
| 1 | Cài na-hook | `npm i -g na-hook` |
| 2 | Kết nối AI agent (MCP + skill) | `na-hook setup --agent <agent>` |
| 3 | Tạo dự án cho một game | `na-hook project init --game "<thư mục game>"` (hoặc để agent tự gọi `project_init`) |
| 4 | Giao việc cho agent | "Dùng na-hook dịch game tại `<thư mục game>` sang tiếng Việt" |
| 5 | Xem và sửa bản dịch | Nhờ agent "mở trang sửa bản dịch", hoặc tự chạy `na-hook ui` rồi bấm **Sửa bản dịch** |
| 6 | Đóng gói bộ cài | Agent gọi `release_prepare`, hoặc `na-hook patch build` → `na-hook package` |

### 1. Cài đặt

Cần **Node.js 16+** (NIKKE cần 22.13+); Frida, inject và bộ cài chỉ chạy trên **Windows**.

```powershell
npm i -g na-hook          # khuyến nghị: lệnh "na-hook" có sẵn ở mọi nơi
na-hook --version         # kiểm tra (in số phiên bản)
```

> **Muốn dùng app có giao diện thay vì gõ lệnh?** Cài [na-hook Studio](#app-na-hook-studio), không cần cài Node.js.

Không muốn cài global: thay `na-hook` bằng `npx -y na-hook` ở mọi lệnh bên dưới.

Không dùng npm: cài bằng script, tự tải bản mới nhất từ GitHub Release vào `%LOCALAPPDATA%\na-hook` (kèm frida) và tạo lệnh `na-hook` toàn cục. Chạy lại script = cập nhật.

```powershell
iex (irm https://raw.githubusercontent.com/ngocanh0202/na-hook/main/install.ps1)
```

(macOS/Linux: `curl -fsSL https://raw.githubusercontent.com/ngocanh0202/na-hook/main/install.sh | bash`)

> `frida` là dependency nên tự được cài theo. Nếu thiếu, REPL sẽ **hỏi** trước khi cài (không tự cài khi chạy qua pipe/MCP; tắt hẳn bằng `NA_HOOK_NO_AUTOINSTALL=1`). Muốn bảng import trong `/pe`, thêm: `npm i -g pe-library`. Các phần cần thêm tuỳ engine: Python 3 (Ren'Py), Python + `pip install UnityPy TypeTreeGeneratorAPI` (Unity assets), `repak` (Unreal), Visual Studio C++ (DLL proxy), Ollama + model Hy-MT cho dịch máy offline (`na-hook mt setup` cài giúp).

#### App na-hook Studio

App Windows để quản lý project dịch, trích xuất chữ, xem và sửa bản dịch, đóng gói bản dịch và kết nối na-hook với các AI trên máy (Claude Code, Codex, Cursor…).

1. Mở [bản phát hành mới nhất](https://github.com/ngocanh0202/na-hook/releases/latest), tải `NaHookStudio-Setup-<phiên bản>.exe`.
2. Chạy file vừa tải. Không cần quyền quản trị.
3. Mở **na-hook Studio** từ menu Start.

Cần Windows 10 1809 trở lên, 64-bit. Bộ cài có sẵn .NET, Node.js và na-hook. Máy thiếu Microsoft WebView2 thì bộ cài tải thêm từ Microsoft, lúc đó cần mạng. Dịch NIKKE, game Unity hay Ren'Py vẫn cần Python; game Unreal cần `repak`.

- **Windows có thể cảnh báo** "Windows protected your PC" vì bộ cài chưa ký số. Chỉ tải từ trang phát hành ở trên. Muốn chắc file không bị sửa, so kết quả của `Get-FileHash <file>` với file `.sha256` đi kèm. Đúng rồi thì bấm **More info → Run anyway**.
- **Phần mềm diệt virus có thể báo nhầm** vì bộ cài kèm Frida, công cụ can thiệp vào chương trình đang chạy. Không cần và không nên tắt diệt virus; nếu file bị chặn, hãy [báo lỗi](https://github.com/ngocanh0202/na-hook/issues).
- **Cập nhật:** từ bản 0.16.0, app hỏi GitHub mỗi ngày tối đa một lần và báo khi có bản mới. Bấm **Tải bản mới**, rồi **Cài và mở lại**. App so SHA-256 của file trước khi cài, không gửi thông tin về bạn hay project. Tắt được trong **Cài đặt**. Bản cũ hơn: đóng app rồi chạy bộ cài mới. Không cần kết nối lại AI; AI đang mở dùng bản mới sau khi khởi động lại.
- **Gỡ:** Settings → Apps → na-hook Studio. Trình gỡ hỏi có ngắt các AI đang dùng na-hook của app không. Project dịch được giữ lại.

#### Cập nhật na-hook

```powershell
npm view na-hook version          # phiên bản mới nhất trên npm
na-hook --version                 # phiên bản đang cài
npm i -g na-hook@latest           # cập nhật
na-hook skills install --global   # chép lại skill mới cho agent (skill là bản sao, không tự cập nhật)
```

- **Đóng agent trước khi cập nhật** (Claude Code, Codex, VS Code…): MCP server `na-hook` đang chạy giữ file, Windows có thể báo lỗi `EBUSY` / `EPERM`. Cập nhật xong mở lại agent để nạp phiên bản mới.
- **Cấu hình MCP không cần làm lại**: đường dẫn `…\npm\node_modules\na-hook\bin\na-hook-mcp.js` không đổi khi cập nhật. Chỉ chạy lại `na-hook setup --agent <agent>` nếu đổi cách cài (global ↔ npx ↔ thư mục code) hoặc đổi bản Node.
- **Skill và `AGENTS.md` trong từng dự án**: chạy lại `na-hook project agents` trong thư mục dự án (skill do `project init` chép vào là bản cũ).
- **Dùng qua npx**: `npx -y na-hook@latest …` luôn lấy bản mới nhất (`npx` có cache, thêm `@latest` để chắc chắn).
- **Plugin Claude Code**: `/plugin marketplace update na-hook` rồi cài lại plugin trong `/plugin`. Plugin ưu tiên bản `na-hook` cài global, nên `npm i -g na-hook@latest` cũng cập nhật luôn MCP của plugin.
- **Cài bằng script**: chạy lại đúng lệnh cài để lấy bản mới.
- Dự án, bản dịch và quyết định duyệt nằm trong thư mục dự án, **không bị ảnh hưởng** khi cập nhật.

### 2. Kết nối AI agent

Một lệnh đăng ký MCP server **và** cài bộ skill. Agent tự chạy lệnh này được (không cần terminal tương tác).

```powershell
na-hook mcp-config --list                 # xem agent nào có trên máy
na-hook setup --agent claude-code         # claude-code | codex | claude-desktop | vscode | cursor | opencode | gemini | windsurf | all
```

Sau đó **khởi động lại agent** (hoặc mở phiên mới). Chi tiết từng agent: [Cấu hình cho client](#cấu-hình-cho-client).

**Claude Code — có thể cài dạng plugin thay cho `setup`** (MCP + skill trong một gói):

```
/plugin marketplace add ngocanh0202/na-hook
/plugin install na-hook@na-hook
```

Plugin chạy MCP qua `bin/na-hook-plugin-mcp.js`: ưu tiên bản `na-hook` đã cài global (có Frida), không có thì tải qua `npx`; nếu cả hai đều không được thì chạy bản trong plugin (đủ công cụ trích xuất/dịch/đóng gói, chỉ thiếu Frida).

### 3. Tạo dự án cho game

Mỗi game có **một thư mục dự án riêng, nằm ngoài thư mục game**. Dự án giữ bản dịch, quyết định duyệt, bản vá và bộ cài; thư mục game chỉ được đọc.

```powershell
mkdir 'D:\VietHoa\Ten Game'; cd 'D:\VietHoa\Ten Game'
na-hook project init --game 'D:\Games\Ten Game'          # thêm --exe '<exe tương đối>' nếu game có nhiều exe
na-hook setup --project .                                # (tuỳ chọn) cấu hình MCP cấp dự án cho agent mở trong thư mục này
```

`project init` tạo `na-hook.project.json` và **tự cài skill** vào `.claude\skills` (Claude Code) + `.agents\skills` (Codex, opencode, Gemini CLI…) của dự án, kèm **`AGENTS.md`** (quy tắc dịch và mục bàn giao cho mọi AI) và `CLAUDE.md` trỏ tới nó; bỏ qua bằng `--no-skills`. Dự án cũ: chạy `na-hook project agents` trong thư mục dự án để thêm hoặc cập nhật. File `AGENTS.md`, `CLAUDE.md` bạn tự viết được giữ nguyên; trong file do na-hook tạo, chỉ phần giữa hai dấu `na-hook:start` và `na-hook:end` được cập nhật. Khi làm qua agent, tool MCP `project_init {game_dir}` làm việc tương tự (mặc định dự án ở `~\.na-hook\projects\<tên game>`). Mở lại dự án ở phiên sau: chạy agent trong thư mục dự án, hoặc đặt `NA_HOOK_WORKDIR=<thư mục dự án>` trong cấu hình MCP.

**Nâng cấp project tạo bằng bản na-hook cũ.** Project cũ vẫn mở được, nhưng muốn lên định dạng mới thì tạo project mới rồi chuyển công sức dịch sang:

```powershell
na-hook project init --game 'D:\Games\Ten Game'                     # trong thư mục project MỚI
na-hook project import-from 'D:\VietHoa\Ten Game cu'                  # xem trước
na-hook project import-from 'D:\VietHoa\Ten Game cu' --apply          # chép bản dịch, duyệt, glossary, hướng dẫn dịch, bản sao lưu NIKKE
```

Sau đó trích xuất lại (`project_extract`; NIKKE: `nikke extract` rồi `nikke import`). Chỉ xoá thư mục project cũ khi kết quả báo `old_project_deletable: true`; nếu không, `keep_reasons` nói còn gì chỉ nằm ở project cũ (xung đột, dòng hỏng placeholder, quyết định duyệt chưa chép, hướng dẫn dịch khác nhau, bản sao lưu NIKKE hỏng).

Qua agent, chỉ cần nói *"chuyển project cũ ở `D:\VietHoa\Ten Game cu` sang project mới"*: agent nạp skill **project-upgrade**, dùng tool MCP `project_import_from`, hỏi bạn trước mọi thao tác ghi vào game (NIKKE: gỡ/cài lại bản vá) và **không tự xoá** project cũ.

Với NIKKE, chạy import **trước** `nikke extract`: thư mục `story/nikke-backups` của project cũ là cách duy nhất gỡ bản vá đã cài từ nó, import sẽ chép sang. NIKKE có nhiều file dịch (`translations.json.parts/`) vì mỗi lần sửa ghi thêm phần mới; project mới import một lần chỉ giữ các phần đang dùng.

Cài skill bằng tay vào một thư mục bất kỳ:

```powershell
na-hook skills install 'D:\VietHoa\Ten Game'   # → <dir>\.claude\skills + <dir>\.agents\skills
na-hook skills install --global                 # → ~\.claude\skills, ~\.agents\skills, ~\.codex\skills
na-hook skills install . --target claude        # chỉ Claude Code
na-hook skills list
```

#### Xem mọi dự án trong terminal: `na-hook ui`

```powershell
na-hook ui        # từ bản 0.11.18; chạy ở thư mục nào cũng được
```

![Giao diện na-hook ui với dữ liệu mẫu](https://raw.githubusercontent.com/ngocanh0202/na-hook/main/docs/images/na-hook-ui.png)

Màn hình liệt kê các project và tiến độ dịch của từng project (tự cập nhật khi file dịch thay đổi). Dùng chuột hoặc phím đều được:

| Chuột | Phím | Việc |
|---|---|---|
| bấm vào dòng, lăn chuột | `↑` `↓` | chọn project |
| nhấp đúp, nút **Mở thư mục** | `Enter` | mở thư mục project |
| nút **Sửa bản dịch** | `E` | mở trình sửa bản dịch trên trình duyệt (dừng khi thoát `na-hook ui`) |
| nút **Thêm project** | `A` | thêm một project, hoặc một thư mục chứa nhiều project |
| nút **Bỏ khỏi danh sách** | `D` | bỏ khỏi danh sách, không xoá file |
| bấm ô tìm | `/` | tìm theo tên hoặc đường dẫn |
| nhấp phải vào project | `Ctrl+P` | mở bảng lệnh |
| nút **Thoát** | `Q` | thoát |

Phần trăm tính theo số câu đã có bản dịch, kể cả câu đang cần xem lại. Khi thêm project, dán đường dẫn bằng `Ctrl+V`. Muốn bôi đen chữ để chép trong lúc giao diện đang mở, giữ `Shift` rồi kéo chuột (tuỳ terminal).

Project trong `~\.na-hook\projects` và project bạn tạo hoặc mở bằng na-hook tự có trong danh sách. Project cũ chưa hiện thì thêm bằng `A`. Danh sách lưu ở `~\.na-hook\projects.json`.

### 4. Giao việc cho agent

Chỉ cần nói:

> Dùng na-hook dịch game tại `D:\Games\Ten Game` sang tiếng Việt.

Agent nạp skill **điểm vào** rồi đi lần lượt các skill sau. Bộ skill nằm ở `src/skills/` (chuẩn `SKILL.md`, agent nào hỗ trợ skill cũng đọc được):

| Thứ tự | Skill | Dùng khi | Tool chính | Xong thì sang |
|---|---|---|---|---|
| 0 | `na-hook-setup` | Agent chưa có tool na-hook / MCP lỗi | `na-hook setup`, `mcp-config` | 1 |
| 1 | `game-translation-workflow` | **Điểm vào**: "dịch / Việt hóa game tại …". Đặt quy tắc **offline trước, Frida sau**, dẫn cả quy trình, và mở trang sửa bản dịch bất cứ lúc nào bạn yêu cầu | `project_status`, `project_init`, `translation_editor` | 2 |
| 2 | `game-discovery` | Nhận diện engine, chọn exe, tìm nơi chứa chữ | `game_profile`, `game_inventory` | 3 |
| 3 | `game-text-extraction` | **Trích xuất chữ từ file game** theo engine: RPG Maker, Ren'Py, Unity (UnityPy, StreamingAssets), Unreal (pak + khoá AES), JSON, Lua/native; Godot/Kirikiri qua tool ngoài | `project_extract`, `extract_strings` | dịch (trong skill 1), rồi 5 |
| 4 | `game-runtime-capture` | **Chỉ khi** bước 3 đã thử hết mà không có chữ **và bạn đồng ý**, hoặc bạn yêu cầu Frida; cũng dùng để thử bản dịch trong game | `frida_spawn`, `load_hook`, `translate_inject`, `native_build` | dịch, rồi 5 |
| 5 | `game-translation-review-release` | Xem, sửa, duyệt bản dịch; dựng bản vá, đóng gói bộ cài | `translation_editor`, `release_prepare`, `release_package` | xong |
| — | `game-nikke`, `game-reverse1999` | Skill riêng từng game (NIKKE PC; Reverse:1999 đang tạm dừng): trích xuất, thứ tự dịch, thử và phát hành. Skill chung trỏ tới khi nhận ra game | `na-hook nikke …`, `project_extract`, `proxy_*` | quay lại skill chung |
| — | `project-upgrade` | Nâng cấp project tạo bằng bản na-hook cũ, chuyển bản dịch sang project mới, hỏi xoá project cũ | `project_init`, `project_import_from`, `project_extract` / `nikke_extract` | skill chung |

**Hướng dẫn dịch:** `project init` tạo `translation-guide.md` trong thư mục dự án: bảng nhân vật, cặp xưng hô (ai gọi ai là gì, tự xưng là gì), giọng văn. Mỗi lô dịch đều kèm file này nên agent không quên; agent điền bảng từ tên người nói và **hỏi bạn** khi chưa rõ giới tính hay quan hệ, thay vì đoán. Dự án NIKKE có sẵn bảng nhân vật chính, xưng hô và thuật ngữ để bạn duyệt. Bạn sửa file bằng trình soạn thảo bất kỳ.

Giữa bước 3/4 và bước 5 là vòng dịch của skill 1: `translation_batch` → dịch → `translation_apply` → `validate_translations` → `font_check`. Agent không tự duyệt thay bạn; bạn duyệt trong trang sửa bản dịch (hoặc file `.html` gửi người khác) trước khi đóng gói.

**Chọn AI hay dịch máy:**

- **AI trong phiên làm việc** (mặc định) phù hợp với hội thoại, tên riêng và xưng hô. Agent lấy ngữ cảnh qua `translation_batch`, dịch rồi lưu qua `translation_apply`.
- **Dịch máy Hy-MT** (offline, en → vi, chạy trên máy bạn) nhanh hơn nhưng cần rà soát. Nói rõ với agent nếu muốn dùng, ví dụ "dịch máy toàn bộ rồi AI sửa lại". Cách cài và lệnh: [Dịch bằng AI hoặc dịch máy Hy-MT](#dịch-bằng-ai-hoặc-dịch-máy-hy-mt).

### 5. Xem và sửa bản dịch

Mỗi dòng có trạng thái duyệt: **Chờ duyệt** → **Đã duyệt** hoặc **Cần sửa** (kèm ghi chú). Sửa bản dịch thì quyết định duyệt cũ bị xóa.

**Trong app na-hook Studio** (từ bản 0.21.0): mục **Bản dịch**, hoặc nút **Mở bản dịch** ở từng project. Lọc theo trạng thái, file nguồn và vị trí, tìm, sửa, duyệt nhiều câu một lúc, sửa hướng dẫn dịch. Phím tắt: `Ctrl+S` lưu, `Ctrl+Enter` lưu và duyệt, `Alt+↓` / `Alt+↑` sang câu sau / trước, `Ctrl+F` tìm. Sửa được cả khi AI đang dịch: câu vừa bị đổi ở nơi khác thì app hiện cả hai bản để bạn chọn. Project ở máy khác vẫn mở bằng trang trên trình duyệt.

**Trang sửa bản dịch** chạy trên máy bạn (`http://127.0.0.1:<port>/`): lọc Chưa dịch / Chờ duyệt / Cần sửa / Đã duyệt / Nguồn đã đổi / Có cảnh báo, tìm kiếm, xem file nguồn, ngữ cảnh, thuật ngữ; nút **Lưu**, **Duyệt**, **Cần sửa**. Các cách mở:

- **Nhờ agent**: nói "mở trang sửa bản dịch" ở bất kỳ bước nào, kể cả khi agent đang dịch. Agent gọi `translation_editor`, đưa bạn địa chỉ, tạm dừng ghi bản dịch tới khi bạn bảo tiếp. Trang này chạy bên trong MCP server của agent nên **sẽ tắt khi agent khởi động lại**.
- **Từ danh sách dự án**: chạy [`na-hook ui`](#xem-mọi-dự-án-trong-terminal-na-hook-ui), chọn dự án rồi bấm **Sửa bản dịch**. Trang dừng khi thoát `na-hook ui`.
- **Tự mở**, không phụ thuộc agent. Trang chạy trong terminal của bạn tới khi bấm Ctrl+C:

  ```powershell
  na-hook translate edit --project 'D:\VietHoa\Ten Game'
  ```

  `--project` nhận **thư mục dự án** (chứa `na-hook.project.json`), không phải thư mục game. Bỏ `--project` thì lệnh dùng dự án ở thư mục hiện tại hoặc `NA_HOOK_WORKDIR`. Nếu không mở được dự án (ví dụ thư mục game đã bị chuyển đi), lệnh in lý do và thoát.

Hai trang cùng mở một lúc vẫn an toàn: mỗi lần lưu đều kiểm tra phiên bản, không ghi đè lên chỗ người khác vừa sửa.

**Duyệt theo cách khác:**

| Người duyệt | Cách làm |
|---|---|
| Ở nơi khác, không cài na-hook | `na-hook translate review [--only unreviewed]` (MCP `translation_review_export`) tạo **một file .html** có sẵn dữ liệu. Người duyệt mở bằng trình duyệt, duyệt xong bấm **Tải file kết quả** và gửi lại file `.json` → `na-hook translate import <file.json>` (MCP `translation_import`) |
| Dịch giả dùng bảng tính / Poedit | `/export tr.csv --from translations.json` (hoặc `.po`) → điền cột `value` (CSV còn có cột `review`, `note`) → `na-hook translate import tr.csv` |

Khi nhập lại: bản dịch được kiểm tra placeholder như `translation_apply`; ô trống không xóa bản dịch; mục PO `fuzzy` bị bỏ qua; dòng mà câu gốc (hoặc bản dịch) đã đổi kể từ lúc xuất được báo là xung đột thay vì ghi đè. Sau đó agent gọi `translation_batch {only: "changes_requested"}` để sửa theo ghi chú. Agent không được tự duyệt thay người.

### 6. Đóng gói bộ cài cho người chơi

Kết quả cuối là **một file `release/na-hook-<id>.exe`**: đây là **bộ cài bản dịch**, không phải launcher thay cho game (chỉ mượn icon của game cho dễ nhận).

Người chơi dùng như sau:
1. Chạy `na-hook-<id>.exe` → chọn (hoặc nhập) **đường dẫn thư mục game** → bấm **Cài đặt Việt hóa**. Bộ cài chép bản vá / DLL proxy vào thư mục game rồi đóng lại.
2. **Chơi game như bình thường**: vào thư mục game và mở bằng exe gốc của game (hoặc Steam / shortcut cũ). Bản dịch đã nằm trong game.
3. Muốn trả lại bản gốc: chạy lại bộ cài, chọn cùng thư mục, bấm **Gỡ cài đặt**.

(Khác với `play.bat` của `native_build` / `na-hook play`: hai cái đó là launcher dùng khi **thử** bản dịch trên máy người dịch, không phát hành cho người chơi.)

Với agent: `release_prepare {package_installer: true}` dựng bản vá, kiểm tra preflight và trả `installer_path` (game offline dịch bằng tệp). Thử bộ cài trên **bản sao** game, rồi báo điều bạn thấy trong game để agent ghi qua `patch_preflight`.

| Engine | Lệnh (CLI) | MCP |
|---|---|---|
| RPG Maker MV/MZ | `na-hook extract` → dịch → `na-hook patch build [--font vi.ttf]` → `na-hook package` | `project_extract` → `translation_batch`/`translation_apply` → `release_prepare` (hoặc `patch_build` → `release_package`) |
| Ren'Py (cần Python 3) | như trên; bản vá là `game/zz_na_hook_vi.rpy` | như trên |
| Unreal (cần repak) | `na-hook extract [--aes-key 0x…] [--culture en]` → dịch → `na-hook patch build` → `na-hook package` | `project_extract {aes_key, culture}` → … → `release_prepare` |
| Unity (cần Python + UnityPy) | `na-hook extract` → dịch → `na-hook patch build` → `na-hook package`; bản vá là bản sao đã dịch của các tệp asset | `project_extract` → … → `release_prepare` |
| Unity / Lua (chữ chỉ có lúc chạy) | `na-hook proxy template [--dll version]` → `na-hook proxy build --recipe adapter/recipe.json` → thử DLL trên **bản sao** game → `na-hook proxy evidence --file adapter/version.dll --observed "<chữ đã thấy>"` → `na-hook proxy verify --file adapter/version.dll` → `na-hook package --proxy adapter/version.dll` | `proxy_template` → `proxy_build` → (người thử) → `proxy_evidence` → `proxy_verify` → `release_package {proxy}` |

Hai loại có thể đi chung một bộ cài: `package --proxy` cũng đóng gói `release/patch/` nếu có.

**`patch build`**
- Dựng lại `release/patch/` (cấu trúc giống thư mục game) từ các dòng đã dịch; bỏ dòng `needs_review` và dòng **Cần sửa**. `--require-approved` (MCP `require_approved: true`, cũng có ở `package`): chỉ lấy dòng **Đã duyệt**. Kết quả có mục `review` đếm số dòng đã duyệt / chờ duyệt / cần sửa.
- Báo dòng cũ (`stale`, game đã đổi từ lần trích xuất → chạy `extract` lại), tin nhắn RPG Maker quá 4 dòng, và font của game thiếu chữ Việt.
- `--font`: tệp .ttf/.otf trong project, phải đủ 134 chữ cái tiếng Việt (thiếu là bị từ chối). RPG Maker MV sửa `fonts/gamefont.css`, MZ sửa `System.json`; Ren'Py thay font qua `config.font_replacement_map`.
- Tệp tự thêm tay: đặt ở `release/patch-extra/` (cùng cấu trúc thư mục game).

**Bộ cài làm gì**
- Kiểm tra đúng phiên bản game (hash exe); game khác phiên bản thì từ chối.
- Tệp mới được thêm; tệp có sẵn chỉ bị thay khi còn khớp bản gốc lúc đóng gói. Bản gốc được sao lưu ra `%LOCALAPPDATA%\na-hook\installs` và trả lại khi gỡ.
- Có nhật ký giao dịch: tắt máy giữa chừng thì lần sau vẫn gỡ / hoàn tác được. Tệp do game tự tạo sau khi cài (ví dụ `.rpyc`) cũng được dọn khi gỡ.
- Thư mục game cần quyền ghi (Program Files): bộ cài hỏi rồi tự chạy lại với quyền Admin.

**Lưu ý**
- Khi đóng gói, thư mục game phải đang chứa **bản gốc**: `package` từ chối nếu tệp game giống hệt tệp trong `release/patch` hoặc đã có sẵn tệp do na-hook tạo (dấu hiệu đã thử bản vá trực tiếp vào game).
- `proxy build` biên dịch DLL native bằng Visual Studio C++ (tự tìm qua vswhere). DLL proxy chuyển tiếp mọi export về DLL thật trong System32 và không ghi log/`untranslated.txt` vào thư mục game trừ khi `nahook.cfg` bật `log=1` / `untranslated=1`.
- Đường dẫn chuyển tiếp của DLL proxy là đường dẫn tuyệt đối theo thư mục Windows của máy build (thường `C:\Windows`): máy người chơi cài Windows ở chỗ khác sẽ không mở được game với DLL này (gỡ cài đặt là khôi phục).
- `proxy_evidence` chỉ ghi khi **người** đã thử DLL và xác nhận thấy chữ dịch — agent không được tự điền.
- Game không có icon nhúng: thêm `--icon <file .ico trong project>`. Xem [cách chạy fixture và kiểm tra bản phát hành](specs/001-game-localization-workflow/quickstart.md).

### Xuất phụ đề cho ScreenTrans

ScreenTrans đọc chữ trên màn hình bằng OCR rồi vẽ bản dịch có sẵn đè lên, nên người chơi xem được bản dịch mà không phải sửa file game. Cách này hợp với game online, hoặc khi muốn xem thử trước khi đóng gói.

```powershell
na-hook subs export --project "D:\Viet-hoa\GameX"                  # mọi câu đã dịch
na-hook subs export --project "D:\Viet-hoa\GameX" --approved-only   # chỉ câu đã duyệt
```

- File nằm ở `release\<tên game>.screentrans.json` trong dự án; đổi chỗ bằng `--out <file>`. Agent dùng tool `subs_export`; trong na-hook Studio là menu **⋯ → Xuất phụ đề ScreenTrans**.
- Markup và mã điều khiển được bỏ, placeholder (`{0}`, `%d`…) giữ nguyên. Câu bị giữ lại theo cùng quy tắc với bộ cài, trừ việc lệch markup không bị tính là lỗi.
- Một câu gốc có nhiều bản dịch thì chỉ giữ một: câu đã duyệt, rồi câu gặp nhiều nhất.
- Phiên bản game được đọc tự động với đa số game Unity (gồm NIKKE). Không đọc được thì na-hook cảnh báo; điền bằng `--game-version 1.2.3`. Tên game đổi bằng `--title`.

### Trang web cho người chơi, đăng lên GitHub

Từ một project đang dịch, na-hook tạo trang web tiếng Việt cho người chơi: đã dịch tới đâu, tải ở đâu, cài thế nào. Trang và bộ cài đăng được lên GitHub, mỗi game một repo và một địa chỉ.

```powershell
na-hook site build   --project "D:\Viet-hoa\GameX"    # tạo hoặc cập nhật trang trong thư mục website, chưa đăng gì
na-hook site images  --project "D:\Viet-hoa\GameX"    # tìm ảnh trong game, chép vào website-images để chọn
na-hook site publish --project "D:\Viet-hoa\GameX"    # xem trước những gì sẽ công khai, kèm mã xác nhận
na-hook site publish --project "D:\Viet-hoa\GameX" --confirm <mã>   # đồng ý và đăng
na-hook site unpublish --project "D:\Viet-hoa\GameX"  # gỡ xuống: cũng xem trước rồi mới xác nhận
```

Agent dùng `site_build`, `site_images`, `site_publish`, `site_unpublish`; trong na-hook Studio là menu **⋯ → Trang web cho người chơi**.

- **Cần có để đăng:** [Git](https://git-scm.com) và [GitHub CLI](https://cli.github.com) đã đăng nhập bằng `gh auth login`. na-hook không đọc hay lưu mật khẩu, token.
- **Sửa trang:** chữ, màu, cảnh báo, hỏi đáp nằm trong `website/config.js`; na-hook không ghi đè file này. File mẫu nào bạn đã sửa thì được giữ nguyên. Đổi ảnh: `site build --image bia=website-images/<ảnh>`; chỗ đặt ảnh là `bia`, `canh-bao`, `bieu-tuong` hoặc tên mục.
- **Chia nhóm tiến độ:** có sẵn cho NIKKE, RPG Maker, Ren'Py; game khác chia theo file. Muốn chia lại thì đặt `website.groups.json` trong project.
- **Bộ cài:** lấy file mới nhất trong `release/`, bỏ qua bản thử. Bản đăng trùng thì bỏ qua, bản cũ được giữ. Tùy chọn: `--version 0.2.0`, `--installer <file>`, `--no-installer`, `--repo <tên>`. GitHub nhận file dưới 2 GB.
- **Đứt mạng giữa chừng:** xem trước rồi xác nhận lại, các bước đã xong được bỏ qua.
- **Đã có trang tự làm:** `site build --adopt` chép trang cũ sang `website-backup-<ngày>` rồi thay bằng mẫu mới, giữ lịch sử git và ảnh.
- **Bản quyền:** bản dịch và hình của game thuộc chủ sở hữu game. Họ có thể yêu cầu gỡ dù bạn làm miễn phí.

---

### Dịch từ máy khác

Project nằm ở một máy, người ở máy khác vẫn dịch được mà không phải chép file qua lại. Hai máy đều cần na-hook từ 0.20.0.

**Máy giữ project** (na-hook Studio): **⋯ → Chia sẻ cho máy khác**, chọn cách kết nối, bấm **Bật chia sẻ** rồi gửi mã kết nối.

| Cách kết nối | Khi nào dùng | Lưu ý |
|---|---|---|
| Cùng Wi-Fi | Hai máy chung mạng | Windows hỏi tường lửa thì cho phép ở mạng riêng (Private) |
| Cloudflare | Khác mạng, không muốn tạo tài khoản | Cần `cloudflared`; app hỏi trước khi cài. Mỗi lần bật là một địa chỉ mới, phải gửi lại mã. Có lúc Cloudflare chậm công bố địa chỉ; app chờ tới 2 phút rồi báo, khi đó thử lại hoặc dùng ngrok |
| Địa chỉ khác | ngrok hoặc đường hầm của bạn | Chạy `ngrok http <cổng>` rồi dán địa chỉ `https://…` vào app |

**Máy dịch**: **Thêm từ máy khác**, dán mã và nhập tên. Project hiện trong danh sách, mở ra sửa hoặc **Giao cho AI** như project trên máy mình.

Dùng bằng lệnh:

```powershell
na-hook share --project "D:\Viet-hoa\GameX"               # cùng Wi-Fi; Ctrl+C để ngừng
na-hook share --project "D:\Viet-hoa\GameX" --cloudflare  # qua Internet
na-hook share --project "D:\Viet-hoa\GameX" --address https://ten-cua-ban.ngrok-free.app
na-hook share --project "D:\Viet-hoa\GameX" --new-code    # đổi mã, mã cũ hết dùng được

na-hook remote add <mã> --name Lan    # ở máy dịch
na-hook remote list
na-hook remote open <id>              # mở trang sửa
na-hook remote remove <id>
```

- **Máy dịch làm được:** xem tiến độ, tìm, dịch, sửa, duyệt, ghi chú, sửa hướng dẫn dịch. Lấy chữ từ game, cài vào game, đóng gói và đăng web chỉ làm ở máy giữ project.
- **Bảo mật:** nội dung được mã hoá giữa hai máy; người cùng mạng, Cloudflare và ngrok không đọc được. Ai có mã đều sửa được bản dịch, nên chỉ gửi cho người bạn tin. Mã giữ nguyên tới khi bạn đổi.
- **Xem ai sửa gì:** `remote-edits.jsonl` trong thư mục project ghi thời gian, tên, câu cũ và câu mới.
- **Hai người sửa cùng một câu:** người lưu sau được báo xung đột, câu đã lưu không bị ghi đè.
- Đóng app hoặc tắt máy giữ project là ngừng chia sẻ.

## Dùng CLI không cần agent

Toàn bộ quy trình trên đều chạy được bằng lệnh, trong thư mục dự án:

```powershell
na-hook project init --game 'D:\Games\Ten Game'   # cũng cài skill agent vào .claude/skills + .agents/skills (--no-skills để bỏ)
na-hook ui                                       # danh sách mọi dự án + tiến độ dịch (chuột hoặc phím)
na-hook project status
na-hook profile --json
na-hook inventory --ext json --limit 20
na-hook extract                                  # tự nhận RPG Maker MV/MZ, Ren'Py, Unity, Unreal
na-hook extract --source 'Content/Localization/base.json'   # hoặc chỉ định một file nguồn
na-hook translate edit --project .               # mở trang sửa bản dịch
na-hook patch build                              # rồi: na-hook package
```

- Nhiều EXE ứng viên: xem `exe_candidates` rồi chọn bằng `na-hook profile --exe '<đường-dẫn-tương-đối>' --json`. Danh mục tệp: `next_offset` để sang trang, `--refresh` để quét lại.
- Chữ bắt bằng Frida (Unity, Lua…): `/project_captures` (MCP `project_import_captures`) đưa vào bản dịch của project, có `id` để duyệt và đóng gói vào DLL proxy.
- Game có DLC / bản cập nhật: `na-hook project refresh --source '<nguồn-đã-đổi>'` rồi trích xuất lại nguồn đó (MCP `project_refresh`; `project_update` xem trước hoặc gộp bản cập nhật cho một locale đã cấu hình).
- `na-hook skill export` in đường dẫn skill riêng của game để nạp lại trong phiên agent sau.
- Agent (OpenCode, Codex, Claude Code…): `na-hook setup --project .` (chạy trong thư mục project) ghi cấu hình MCP cấp project (`.mcp.json`, `.vscode/mcp.json`, `.cursor/mcp.json`, `opencode.json`, `.codex/config.toml`, `.gemini/settings.json`) + skill. Hoặc đặt `NA_HOOK_WORKDIR` = đường dẫn project trong cấu hình MCP. Agent gọi `project_status` trước để xác nhận đúng game, rồi `game_profile`, `game_inventory`, `project_extract`.

### Sửa bản dịch khi đang chơi

**OCR cho NIKKE và các game khác**

1. Chạy `na-hook translate edit --project 'D:\VietHoa\Nikke'` (thay đường dẫn bằng project của bạn). Mở URL cục bộ trong trình duyệt, mở **Đang chơi** rồi bấm **Chọn cửa sổ game**.
2. Chỉ cấp quyền chia sẻ cửa sổ game. Kéo chuột khoanh vùng hội thoại trên ảnh xem trước, bấm **Bắt đầu OCR**. Trình duyệt đọc vùng này mỗi giây bằng bộ nhận dạng tiếng Việt và tiếng Anh trên máy. Ảnh không được lưu hoặc gửi ra ngoài máy.
3. Chọn một trong 50 câu gần nhất để tìm theo nguyên văn hoặc bản dịch. Nếu OCR đọc sai hoặc bạn không muốn chia sẻ cửa sổ, nhập lời thoại rồi bấm **Tìm câu**. Kiểm tra ngữ cảnh và mã dòng trước khi sửa và bấm **Lưu**.
4. Bấm **Dừng** để ngừng chia sẻ. Nếu đổi kích thước cửa sổ, chọn lại cửa sổ và khoanh lại vùng thoại.

**Với NIKKE**, dùng OCR hoặc tìm tay, không kết nối Frida. Lưu chỉ cập nhật project. Thoát game và launcher trước khi [áp dụng lại bảng dịch NIKKE](#việt-hóa-nikke-pc). OCR không can thiệp vào tiến trình game. Việc cài bản vá vẫn có rủi ro với game online.

**Hook cho game offline**

Trong phiên CLI đã kết nối Frida, đang bắt câu và đã nạp bản dịch của cùng project, chạy `/editor`. Mở URL được in ra, mở **Đang chơi**, bấm **Bật Hook** và xác nhận game offline. Bạn cần tự kiểm tra điều này vì editor không xác minh trạng thái mạng. Nếu không xác minh được phiên hoặc đường dẫn game đã chọn, hãy dùng OCR. Không dùng Frida với game online hay game có anti-cheat.

Mỗi lần lưu thành công khi bật Hook, editor thử nạp lại bản dịch. Nếu nạp lỗi, thay đổi vẫn còn trong project. Câu hiện trên màn hình có thể chỉ cập nhật khi game hiển thị lại. Một số hook đã lọc câu trùng trước khi gửi tới editor nên lịch sử có thể thiếu lần lặp. Bấm **Tắt Hook** để dừng theo dõi và tự động nạp lại trong editor. Phiên Frida hiện có vẫn chạy.

### Dịch bằng AI hoặc dịch máy Hy-MT

- **AI trong phiên làm việc** phù hợp với hội thoại, tên riêng và xưng hô. Agent lấy ngữ cảnh qua `translation_batch`, dịch rồi lưu qua `translation_apply`. Lệnh `translate ai` dưới đây chỉ xuất lô JSON cho agent, không tự gọi dịch vụ AI.
- **Dịch máy Hy-MT** dùng mô hình dịch Hy-MT 1.8B của Tencent, chạy bằng một server cục bộ trên máy bạn (Ollama, LM Studio hoặc llama.cpp). Không gửi gì ra ngoài, không cần khóa API. Bản dịch máy cần được rà soát trước khi phát hành.

**Cài một lần:**

```powershell
na-hook mt setup          # xem kế hoạch, hỏi [y/N] rồi cài Ollama (winget) và tải model (khoảng 1,4 GB)
na-hook mt setup --status # chỉ xem trạng thái, không cài gì
na-hook translate machine --check   # dịch thử 3 câu, báo tốc độ và lời khuyên
```

`mt setup` không cài gì nếu bạn chưa đồng ý; đặt `NA_HOOK_NO_AUTOINSTALL=1` để tắt hẳn. Qua MCP, agent gọi `mt_setup {}` để xem kế hoạch, hỏi bạn, rồi mới gọi `mt_setup {confirm:true}`; việc cài chạy nền, agent theo dõi bằng `mt_setup {}`. Máy không có winget (macOS, Linux) thì cài tay:

- Ollama: cài từ ollama.com, rồi `ollama pull hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M`. Ollama tự chạy nền khi khởi động máy.
- LM Studio: tìm `Hy-MT3-1.8B`, tải bản Q4_K_M, bật Local Server.
- llama.cpp: `winget install llama.cpp`, rồi `llama serve -hf tencent/Hy-MT3-1.8B-GGUF:Q4_K_M` (bật mỗi lần dùng).

na-hook tự tìm server ở `127.0.0.1` cổng 8080, 1234, 11434 và chọn model có tên chứa `hy-mt`. Đổi bằng `NA_HOOK_MT_URL` (chỉ địa chỉ trên máy này, ví dụ `http://127.0.0.1:8080/v1`) và `NA_HOOK_MT_MODEL`. Model 1.8B bản Q4_K_M chạy được trên GPU 4 GB (ví dụ GTX 1650 Ti); không có GPU vẫn chạy bằng CPU nhưng chậm hơn. Tốc độ thật trên máy bạn: xem `--check`.

Trong MCP, dùng các công cụ sau khi mở dự án bằng `project_init`:

| Công việc | Công cụ MCP | Tham số mẫu |
|---|---|---|
| AI lấy câu chưa dịch | `translation_batch` | `{"only":"untranslated","limit":20}` |
| Kiểm tra server Hy-MT | `translation_machine` | `{"check":true}` |
| Cài Ollama + Hy-MT (sau khi bạn đồng ý) | `mt_setup` | `{}` rồi `{"confirm":true}` |
| Hy-MT dịch thử | `translation_machine` | `{"limit":20}` |
| Hy-MT dịch và lưu bản nháp | `translation_machine` | `{"limit":20,"save":true}` |
| Hy-MT dịch và lưu toàn bộ | `translation_machine` | `{"all":true,"save":true}` |
| AI lấy bản nháp chưa duyệt | `translation_batch` | `{"only":"machine_drafts","limit":20}` |
| AI lưu câu đã sửa | `translation_apply` | Dùng `revision` của lô và `entries` gồm `id`, `expected_value`, `value` |

Bằng CLI:

```powershell
$project = "D:/VietHoa/Ten Game"
na-hook translate ai --project $project --limit 20
na-hook translate machine --project $project --limit 20
# Chỉ thêm --save khi muốn ghi bản nháp vào dự án
na-hook translate machine --project $project --limit 20 --save
# Hoặc xử lý toàn bộ dòng chưa dịch, lưu sau từng lô
na-hook translate machine --project $project --all --save
# Lấy các bản dịch máy chưa duyệt cho AI chỉnh lại
na-hook translate ai --project $project --drafts --limit 20
```

Dùng `--query` để lọc văn bản, `--source` cho đường dẫn nguồn trong dự án. Mặc định xử lý một lô 50 dòng; chọn `--limit` từ 1 đến 500. Dùng `--all` (MCP `all: true`) để chạy hết các dòng chưa dịch khớp bộ lọc; khi đó `limit` chỉ đặt kích thước mỗi lô, mặc định 500. Không có `--save` / `save: true` thì chỉ xem trước. Báo cáo toàn bộ trả tổng số dòng và tối đa 10 ví dụ mỗi loại.

- Mỗi lô lưu độc lập, nên chạy lại được sau khi bị gián đoạn. Dùng `next_offset` của kết quả cho `--offset` tiếp theo; gặp xung đột thì đọc lại lô. Nếu chương trình MCP giới hạn thời gian chờ, dùng CLI cho dự án lớn.
- Chế độ máy bỏ qua dòng đã dịch, chữ in hoa toàn bộ, chữ Kirin và một số mã kỹ thuật. Chuyển các nhãn viết hoa như PLAY cho AI.
- Mỗi dòng gửi nguyên câu cho model; tag, placeholder, số và xuống dòng được giữ chỗ, thuật ngữ glossary được gửi kèm. Model làm mất hay lặp ký hiệu thì dòng đó báo lỗi "Protected tokens changed" và không được lưu.
- Dòng đã lưu có `machine_provider` là `hy-mt`, chưa được duyệt (bản nháp dịch máy cũ từ na-hook bản trước vẫn hiện trong `machine_drafts`). Kiểm tra `errors`, `skipped`, `warnings` và `write.conflicts`: nếu một phần lô lỗi, các dòng hợp lệ vẫn có thể đã được lưu với `--save`.
- Lệnh này không cài bản dịch vào game. Nếu đã mở MCP trước khi cập nhật na-hook, khởi động lại MCP server để có `translation_machine`.

---

## Hướng dẫn riêng từng game

### Bộ cài EXE thử nghiệm cho từng game

Trong thư mục dự án na-hook của game, chạy một trong các lệnh sau trên Windows. Máy đóng gói cần Node.js và trình biên dịch .NET Framework. Máy người chơi dùng EXE với .NET Framework, không cần Node.js hoặc Python.

| Lệnh | Dữ liệu đầu vào |
| --- | --- |
| `na-hook package --game offline` | Dùng cho mọi game offline có bộ dựng: RPG Maker, Ren'Py, Unreal, Unity. Unreal cần repak, Unity cần Python với UnityPy; cả hai cần dữ liệu đã trích xuất. |
| `na-hook package --game reverse1999` (tạm dừng) | Thay trực tiếp bảng đăng nhập và bảng tiếng Anh .json.dat trên bản sao. Giữ 48 byte đầu và giải mã lại để kiểm tra. Game có thể tải lại tài nguyên hoặc từ chối dữ liệu đã thay đổi. |
| `na-hook nikke package` (hoặc `na-hook package` trong dự án NIKKE) | Đóng gói các dòng đã dịch trong project (như `nikke apply`): bảng đã dịch, DLL trung gian và `sqlite3.dll` gốc của game. Cần `na-hook nikke setup`, thư mục NIKKE/game và Unity cùng trong một thư mục cha. Bộ cài hỏi người chơi về rủi ro khóa tài khoản trước khi cài. |

Các lệnh xuất EXE trong `release` và in JSON có `installer_path`. Thêm `--require-approved` để chỉ dùng dòng đã duyệt, trừ gói NIKKE. Hãy thử trên bản sao trước khi phát hành. Các gói thay tệp có thể chứa tài nguyên của game.

Thoát game và launcher. Đặt EXE cạnh thư mục dữ liệu của game hoặc chọn thư mục gốc thủ công. Với NIKKE chọn thư mục chứa cả `NIKKE` và `Unity`. Mở cùng EXE để **Cài đặt** hoặc **Gỡ cài đặt**. Để cập nhật bản dịch, chạy EXE mới và bấm **Cài đặt**: nó kiểm tra trước, tự gỡ bản cũ rồi cài bản mới; nếu bị từ chối thì bản cũ vẫn nguyên. EXE mới cũng gỡ được bản cũ. Riêng bản cũ do EXE đóng gói trước khi có tính năng này phải gỡ bằng chính EXE đó. Nhật ký và bản sao lưu nằm trong `%LOCALAPPDATA%/na-hook/installs`. Nếu game cập nhật làm thay đổi tệp, bộ cài có thể từ chối thao tác để tránh ghi đè. Gói NIKKE chỉ cài được lên đúng phiên bản dữ liệu game đã dùng để đóng gói.

Để kiểm tra tự động, lưu JSON của lệnh đóng gói dưới dạng UTF-8 rồi chạy `node test/check-game-install.js <project> <result.json>` từ kho mã nguồn với EXE do bạn tự dựng. Bài thử dùng thư mục tạm và gọi mã cài/gỡ trong EXE. Cần kiểm tra riêng hội thoại, phông chữ và giao diện khi chơi.

### Reverse:1999 PC Global (tạm dừng)

> **Tạm dừng.** Phần này được giữ nguyên nhưng hiện không phát triển thêm. Lần cuối kiểm chứng là PC Global 3.9.1; bản game mới hơn có thể không chạy. Đây là game online nên cũng có rủi ro tài khoản.

Trích xuất bằng `project_extract` từ các bảng `json_language_*.json.dat` và `EN_Language.json`. Bản dịch hiện trong game qua DLL proxy `version.dll` + `na-hook-translations.tsv` (kiểm chứng trên PC Global 3.9.1), không thay bảng gốc. Thứ tự dịch (UI trước, rồi cốt truyện theo chương), cách thử và phát hành nằm trong skill [`game-reverse1999`](src/skills/game-reverse1999/SKILL.md).

---

## Engine hỗ trợ

| Engine / Runtime | Lấy text | Áp bản dịch (RAM) | Không cần Frida (`native_build`) | Bộ cài cho người chơi | Ghi chú |
|---|---|---|---|---|---|
| **RPG Maker MV/MZ** | `na-hook extract` (lời thoại, lựa chọn, tên người nói, database, thuật ngữ System) | – (không cần) | – | ✅ thay `data/*.json` (+ font) | Giữ mã `\C[n]`, `\N[n]`, `\.`, `\|` (`/validate` kiểm tra); tối đa 4 dòng mỗi hộp thoại |
| **Ren'Py** | `na-hook extract` (đọc `.rpyc` / `.rpa` / `.rpy` offline, cần Python 3) | – (không cần) | – | ✅ thêm `game/zz_na_hook_vi.rpy` (+ font) | Giữ tag `{b}`, `{w=0.5}`, `[player]` |
| **Unreal UE4 / UE5** | `na-hook extract` trong project, hoặc `/unreal_extract` → `/unreal_import` (`.locres` trong pak, cần [repak](https://github.com/trumank/repak)) | ✅ patch pak + `/unreal_mount` | ✅ (mount ảo trong DLL) | ✅ pak vào `Paks/~mods` | Pak mã hoá: cần khoá AES (`--aes` / `--aes-key`). Game bật kiểm tra chữ ký pak có thể từ chối pak lạ |
| **Unity Mono** | `na-hook extract` / `/unity_extract` (UnityPy), `/hook unity` | ✅ setters + `OnEnable` | ✅ | ✅ thay tệp asset (+ DLL proxy cho chữ tạo trong code) | API `mono_*` |
| **Unity IL2CPP** | `na-hook extract` / `/unity_extract` (UnityPy), `/hook unity` | ✅ setters + `OnEnable` | ✅ | ✅ thay tệp asset (+ DLL proxy cho chữ tạo trong code) | API `il2cpp_*` của `GameAssembly.dll` (game xoá/làm rối export thì không dùng được) |
| **Lua** (DLL riêng: `lua51.dll`, `xlua.dll`, `tolua.dll`…) | `/hook lua` | ✅ `lua_tolstring` | ✅ | ✅ DLL proxy | Lua link tĩnh vào exe: `/hook_exports` |
| **Native / GDI** | `/hook generic`, `/hook_exports` | ✅ `DrawTextW`/`TextOutW`/`ExtTextOutW` | ✖ | ✖ | |
| **Godot** | `/hook godot` (thử nghiệm) | ✖ | ✖ | ✖ | Nên dùng `.translation` / CSV trong `.pck` (GDRE Tools) |
| **RPG Maker XP/VX/Ace**, **Kirikiri** | tool riêng (Translator++, patch.xp3) | – | – | ✖ | |

`/profile` (MCP `game_profile`) trả thêm `routes` (hướng dịch theo engine + các bước) và `fonts` (độ phủ tiếng Việt). `main_exe` được chấm điểm (Unity `<Tên>.exe` cạnh `<Tên>_Data`, Unreal `*-Shipping.exe`, loại crash handler / installer / redist); `exe_candidates` liệt kê các lựa chọn kèm lý do, và profile ghi chú khi không chắc chắn.

### Unity

```bash
fg> /unity_extract                   # đọc text từ asset bằng UnityPy -> translations.json, dịch trước khi chơi
fg> /spawn Game.exe                  # (chỉ khi còn chữ chưa lấy được) bắt UI text lúc chạy
fg> /hook unity                      # setters + prefab qua OnEnable
fg> /resume                          # ...chơi...
fg> /export translations.json        # merge, rồi dịch
fg> /inject translations.json        # áp bản dịch trong RAM, vẫn bắt chuỗi chưa dịch (/untranslated)
```

Cần Python 3 + `pip install UnityPy TypeTreeGeneratorAPI` (`NA_HOOK_PYTHON` để chọn interpreter). Gói thứ hai dựng lại type tree mà bản phát hành của game thường bỏ đi; MonoBehaviour vẫn không đọc được sẽ bị bỏ qua và được báo số lượng.

Trong project, `na-hook patch build` ghi bản dịch vào **bản sao** của các tệp asset (thư mục game không đổi):
- TextAsset dạng JSON, CSV/TSV hoặc từng dòng: chỉ thay chữ, giữ nguyên định dạng. Bảng có dòng tiêu đề ngôn ngữ (`EN`, `Japanese`…) chỉ đổi cột nguồn; nếu không có thì cột đầu được coi là mã và giữ nguyên.
- MonoBehaviour: thay các trường chữ, bỏ qua tên, khoá và trường kỹ thuật. Câu không ghi được nằm trong `unmatched` kèm lý do.
- Mỗi tệp được mở lại để kiểm tra sau khi ghi; tệp không dựng lại được chính xác nằm trong `skipped_files`. Bundle Addressables được tắt kiểm tra CRC trong `catalog.json`.
- Chưa hỗ trợ: đổi font, catalog Addressables dạng nhị phân, bundle mã hoá. Hãy thử trên bản sao của game.

### Unreal (UE4 / UE5)

```bash
fg> /unreal_extract [--aes 0xKEY]    # repak unpack */Content/Localization/** -> work dir; báo culture
fg> /unreal_import en                # .locres "en" -> translations.json (ngữ cảnh namespace/key)
    ...dịch (translation_batch / translation_apply)...
fg> /unreal_build en                 # .locres đã dịch (giữ version, key, hash) -> work dir/unreal/zz_na-hook_P.pak
fg> /spawn Game-Win64-Shipping.exe
fg> /unreal_mount                    # PHẢI trước /resume: pak được mount lúc khởi động
fg> /resume
```

Patch pak ghi đè text của culture đang dùng (vd. `en`) nên không cần game hỗ trợ tiếng Việt. Mount ảo hook `FindFirstFile(Ex)W` / `FindNextFileW` / `CreateFileW` / `GetFileAttributes(Ex)W` để engine thấy `zz_na-hook_P.pak` trong `Content/Paks` — file thật vẫn ở thư mục làm việc. UE5 IoStore: `.locres` vẫn nằm trong `.pak` nên repak đủ dùng. Để phát hành, dùng luồng project (`na-hook extract` → `patch build` → `package`), bộ cài đặt pak vào `Paks/~mods`.

---

## Khi trích xuất offline không được: dịch lúc chạy bằng Frida

Chỉ dùng khi đã thử hết cách đọc file game mà không ra chữ người chơi thấy, hoặc khi muốn **thử** bản dịch ngay trong game. Frida chỉ thấy chữ hiện trên màn hình lúc có người chơi, và có thể bị anti-cheat phát hiện (xem [Lưu ý an toàn](#lưu-ý-an-toàn--giới-hạn)). Khi làm qua agent, skill `game-runtime-capture` chỉ dùng hướng này sau khi bạn đồng ý.

### Bắt chuỗi, dịch, inject

```bash
na-hook "C:\Games\X"
fg> /spawn Game.exe
fg> /hook lua            # hoặc unity / unity_mono / auto; /hook tag_detect = bắt kèm phân loại tag
fg> /resume
    ...chơi qua menu, hội thoại, mô tả vật phẩm...
fg> /log 50
fg> /export translations.json --lang vi
    ...dịch (AI qua translation_batch / translation_apply, hoặc sửa tay) → /validate translations.json...
fg> /inject translations.json
fg> /untranslated              # chuỗi mới gặp nhưng chưa dịch
fg> /export translations.json --from untranslated
    ...dịch tiếp → /inject translations.json (nạp lại)...
```

Mỗi entry: `{ "key": "Score: %d", "value": "", "tags": ["%d"], "source_fn": "lua_tolstring" }`. Chạy lại `/export translations.json` bao nhiêu lần cũng được: chuỗi mới được thêm vào cuối, `value` đã dịch giữ nguyên. Quy tắc giữ placeholder: [Định dạng bản dịch và placeholder](#định-dạng-bản-dịch-và-placeholder).

Hook inject: Unity UI text (`set_text` của `Text`/`TMP_Text`/`TextMesh`/`TextElement`/`GUIContent` + `OnEnable` cho text có sẵn trong prefab, IL2CPP và Mono), `lua_tolstring` (cập nhật cả `*len`), `mono_string_new`, `mono_string_new_len`, `DrawTextW` / `TextOutW` / `ExtTextOutW` (bản `*A` chỉ nhận bản dịch thuần ASCII). Tất cả chỉ trong RAM — thư mục game không bị thêm/sửa file nào.

Một số game chặn inject (ví dụ Reverse:1999); khi đó dùng DLL proxy (xem [Đóng gói](#6-đóng-gói-bộ-cài-cho-người-chơi)).

### Chưa bắt được gì? Thang leo fallback

1. `/files` → chọn file data lớn chưa rõ định dạng → `/strings <file> 6` xem có text không. Có câu đọc được thì quay lại đường trích xuất bằng file.
2. `/pe <exe>` → đọc import table, tìm hàm lạ (không phải `lua_*`/`mono*`) → `/hook_exports <tên> --arg 1 --enc utf16` thử từng arg/encoding.
3. Unity mà `/hook unity` báo `NONE` (export `il2cpp_*` bị xoá/làm rối) → đọc asset bằng `/unity_extract`, hoặc dump bằng **AssetRipper**.
4. Game pack text vào file riêng: RPG Maker MV/MZ, Ren'Py, Unreal → dùng luồng project (`na-hook extract`); định dạng khác → giải nén bằng tool chuyên dụng.

### Kiểm tra trong game và font tiếng Việt

Chữ hiện ô vuông → font không có glyph tiếng Việt. Chạy `/fonts` (MCP `font_check`): liệt kê font thiếu chữ nào và cách thay theo engine. Sau đó thử inject lại với `--font`.

**Kiểm tra (`/fonts`, `font_check`)** — kiểm tra offline thuần (không cần Frida, không cần chạy game). Ngoài font rời, còn đọc font đóng gói trong asset Unity: font TTF nhúng và font asset TextMeshPro có số liệu độ phủ thật; font động (chỉ ghi tên font OS) và font bitmap được báo là "không kiểm chứng được offline". Cần Python + UnityPy (không có thì chỉ kiểm tra font rời). Kết quả cache theo thư mục game; `--refresh` (CLI) / `refresh:true` (MCP) để quét lại.

**Ghi đè font lúc chạy** — mặc định **TẮT**. Bật bằng `/inject <tr.json> --font "Segoe UI"` (MCP: `translate_inject` với `font: "Segoe UI"`; font mặc định là Segoe UI). `--no-tmp` (MCP `font_tmp:false`) tắt phần TextMeshPro.
- **UGUI (`UnityEngine.UI.Text`)**: label đã dịch **có chứa dấu tiếng Việt** được đổi typeface sang font OS đã chọn; cỡ chữ, màu, căn lề, style giữ nguyên. Label dịch chỉ gồm ASCII giữ font gốc. Đây là đánh đổi có chủ đích: hiện đúng tiếng Việt, đổi lại các label đó đổi kiểu chữ. Muốn giống giao diện gốc, trỏ `--font` tới font có tiếng Việt gần với font gốc.
- **TextMeshPro**: thêm font fallback toàn cục để TMP rơi về font OS khi thiếu glyph, **không** đổi font/style chính.
- Chỉ trong RAM, không ghi gì vào thư mục game; chạy được cả phiên elevated (font được chuyển qua IPC của helper).
- **Giới hạn**: chỉ Windows; chỉ áp dụng cho game na-hook inject được (game chặn inject như Reverse:1999 thì không áp dụng — các game đó hiển thị bản dịch bằng cách khác, dùng font riêng và không bị ô vuông); runtime native không Frida (`native_build`) **chưa** hỗ trợ ghi đè font (chỉ đường inject Frida).
- Tràn khung UI → rút gọn bản dịch (xem cảnh báo của `/validate`).

### Chơi thử có bản dịch

```bash
na-hook play "D:\Games\X" [--exe Game.exe] [--tr translations.json]
```

Spawn bằng Frida → mount (Unreal) → inject → resume; khi tắt game, chuỗi chưa dịch được tự merge vào `translations.json`.

**Không cần Frida**: `/native` (MCP `native_build`) sinh project trong `work dir/native/<64|32>bit/`: `nahook_launch.exe` mở game ở trạng thái tạm dừng, nạp `nahook_rt.dll` (MinHook) **từ thư mục làm việc** vào tiến trình rồi cho game chạy. Runtime xử lý Unity (IL2CPP/Mono), Lua, mount ảo Unreal, template; chuỗi chưa dịch ghi vào `untranslated.txt` (nhập lại: `/export translations.json --from untranslated.txt`).
1. `build.bat` một lần (Visual Studio C++ hoặc MinGW-w64, đúng 32/64-bit của game)
2. `play.bat` để chơi. Sửa bản dịch → chạy lại `/native` để cập nhật bảng dịch (không cần build lại).

### Elevated helper (UAC) — khi game yêu cầu quyền admin

Mặc định na-hook chạy **không cần quyền admin**. Chỉ khi **người dùng chủ động yêu cầu** (`--elevated` hoặc `elevated: true`) cho một game offline được phép, na-hook mới mở một **helper riêng có quyền admin** qua UAC:

```
OpenCode / MCP (không admin)
  → App + ElevatedFridaCtrl (broker, không admin)
     → helper Node qua UAC (admin) → FridaCtrl thật → game
```

- **Chỉ helper được nâng quyền**; OpenCode/MCP/CLI vẫn chạy quyền thường. UAC prompt hiển thị bình thường — không có bypass, không nâng quyền ngầm.
- Helper bị **khoá vào đúng 1 operation khởi tạo** (`spawn`/`attach` ghi trong config: loại operation + target + **đúng danh sách args**, **dùng 1 lần**): đổi target/args, đảo spawn↔attach hay gọi lại lần nữa đều bị từ chối (`TARGET_NOT_ALLOWED` / `INITIAL_TARGET_USED`), không có `eval`/script tuỳ ý/đọc-ghi file tuỳ ý. Bản dịch được tiến trình thường đọc rồi gửi **dữ liệu** (giới hạn số entry + dung lượng ở **cả hai phía**), helper không nhận đường dẫn file dịch.
- Config mỗi phiên một tên file riêng (không đè nhau giữa 2 tiến trình), tự tạo work dir nếu chưa có; helper có **watchdog chờ kết nối** và startup có **deadline** gồm cả handshake; nếu operation Frida đầu tiên thất bại thì broker **và** helper cùng dọn dẹp (spawn thành công nhưng attach lỗi → PID bị kill, không mồ côi process).
- Kênh IPC local (named pipe) có **token phiên 256-bit** + so sánh timing-safe, chỉ **1 client**, giới hạn frame 128 MiB; config chứa token nằm trong work dir (mode `0600`) và bị **xoá ngay sau handshake** (hoặc khi khởi động thất bại).
- Unreal mount kiểm tra **cả hai phía**: thư mục `Paks` phải thuộc game root đã duyệt, file pak thật phải thuộc work dir, tên ảo là basename trơn.
- Helper **tự thoát** khi phiên kết thúc (stop/detach/game thoát/broker đóng). Sau đó `get_captures`, search, export vẫn đọc được dữ liệu đã giữ lại; lệnh `spawn`/`attach` tiếp theo mở phiên mới.
- Một App chỉ có **1 phiên target**: đang có phiên (thường hay elevated) thì start mới bị từ chối — phải stop/detach trước.

**Lỗi thường gặp:**

| Lỗi | Ý nghĩa & cách xử lý |
|---|---|
| `740` / `0x2E4` (start thường) | Game yêu cầu admin → thử lại với `elevated: true` / `--elevated` **sau khi người dùng đồng ý** |
| `1223` | Người dùng **từ chối UAC** → không có helper nào chạy, không còn config/pipe sót lại; hỏi lại người dùng |
| `ELEVATED_STARTUP_TIMEOUT` | Helper không kết nối kịp (UAC treo, AV chặn...) → thử lại, kiểm tra prompt UAC |
| `5` (access denied) | Thiếu privilege hoặc process được bảo vệ — **không** đồng nghĩa cần admin |

**Không dùng cho**: bypass UAC, Windows service/scheduled task, Frida server mở, chạy OpenCode/MCP as Administrator. Cần **cùng tài khoản Windows** qua UAC (nhập credential admin khác chưa được hỗ trợ).

**Checklist kiểm chứng thủ công trên Windows** (test Linux chỉ kiểm chứng logic + transport, chưa kiểm chứng UAC thật):
1. Spawn/attach thường vẫn chạy, không có UAC prompt.
2. `elevated: true` với exe `requireAdministrator`: approve UAC → load hook → inject → resume → captures → detach.
3. Từ chối UAC: báo lỗi `1223`, không còn helper/config/pipe, MCP vẫn phản hồi bình thường.
4. Đường dẫn game có dấu cách + cùng tài khoản UAC; credential khác báo lỗi rõ ràng.
5. Đóng OpenCode/MCP giữa phiên → helper tự dọn dẹp.
6. Thư mục game không thay đổi, không có tiến trình OpenCode nào chạy admin.

---

## Tham khảo

### Tính năng

- **Nhận diện engine/runtime** (Unity Mono/IL2CPP, Unreal UE4/UE5, Godot, RPG Maker, Ren'Py, Kirikiri, Lua, 32/64-bit) + **hướng dịch khuyến nghị** theo engine
- **Engine dịch bằng tệp, không cần Frida**: RPG Maker MV/MZ (`data/*.json`), Ren'Py (`.rpyc` / `.rpa` / `.rpy`, đọc offline), Unity assets (UnityPy, TextAsset + MonoBehaviour), Unreal (`.locres`, hỗ trợ khoá AES) → `patch_build` dựng bản vá trong project
- **Unity (Mono + IL2CPP)**: đọc thẳng TextAsset/MonoBehaviour bằng **UnityPy** để dịch trước khi chơi; chữ còn thiếu thì hook `Text` / `TMP_Text` / `TextMesh` / `TextElement` / `GUIContent` + `OnEnable` qua API `mono_*` / `il2cpp_*`
- **Unreal (UE4 + UE5)**: tách `.locres` từ pak (repak) → `translations.json` → `.locres` đã dịch → patch pak trong thư mục làm việc → **mount ảo** (engine "thấy" pak trong `Content/Paks` nhưng file thật nằm ngoài)
- **Lua / native**: `lua_tolstring`, `mono_string_new*`, GDI `*W`, export tùy ý
- **Dịch**: `translations.json` (merge, không mất bản dịch cũ), template cho chuỗi động (`Score: %d` → `Score: 120`), glossary, validate (placeholder sai = lỗi), dịch theo lô cho AI (`translation_batch` / `translation_apply`), dịch máy offline Hy-MT (`translation_machine`, cài bằng `mt_setup`), CSV / PO
- **Danh sách dự án trong terminal** (`na-hook ui`): tiến độ dịch từng dự án, mở thư mục, mở trang sửa bản dịch; dùng được cả chuột và phím
- **Xem và duyệt**: trang sửa bản dịch cục bộ (`translation_editor` / `na-hook translate edit`), file review `.html` gửi người khác
- **Áp bản dịch**: Frida (`translate_inject`, `na-hook play`) hoặc **runtime native** không cần Frida (`native_build`: launcher + DLL MinHook, nạp DLL từ thư mục làm việc vào tiến trình game)
- **Bộ cài cho người chơi** (`release_prepare` / `release_package`): một file `.exe` chỉ để **cài bản dịch vào game** (chọn thư mục game → Cài đặt / Gỡ cài đặt), không dùng để mở game; kiểm tra đúng phiên bản game, sao lưu và khôi phục tệp gốc. Unity / Lua đi kèm DLL proxy (`proxy_template` → `proxy_build`) được chép cạnh exe game, tự nạp khi mở game bằng exe gốc
- **Kiểm tra font** tiếng Việt (đọc `cmap` TTF/OTF/TTC; font đưa vào bản vá phải đủ 134 chữ cái tiếng Việt)
- **MCP Server** (stdio, 59 tools) + **bộ skill** (có skill riêng cho NIKKE; skill Reverse:1999 đang tạm dừng) + **plugin Claude Code**: Claude Code, Codex, Claude Desktop, VS Code, Cursor, opencode, Gemini CLI, Windsurf… điều khiển toàn bộ quy trình; skill bắt agent **trích xuất chữ từ file game trước**, Frida chỉ là phương án cuối
- **Game inventory** (`game_inventory` MCP tool + `/inventory` REPL): quét game một lần → manifest toàn bộ file (ngoài game folder) → JSON giới hạn + lọc/paging trên snapshot đã cache

### Chạy CLI / REPL trực tiếp

```bash
npx na-hook                                # dùng thử, thư mục hiện tại
na-hook                                    # đã cài global: thư mục hiện tại (cwd)
na-hook run "C:\Games\Ten Game"            # hoặc: na-hook "C:\Games\Ten Game"
na-hook --help                             # mọi lệnh
```

| Lệnh | Ý nghĩa |
|---|---|
| `na-hook` | Trỏ vào **thư mục hiện tại** (nơi bạn đang đứng) |
| `na-hook run "C:\Games\Ten Game"` | Trỏ vào **thư mục khác** |
| `na-hook "C:\Games\Ten Game"` | Tương đương `run` (positional) |
| `na-hook mcp` | Chạy **MCP server** (stdio) cho AI agent |
| `na-hook setup` / `mcp-config` / `skills install` | Kết nối AI agent (xem [Bắt đầu nhanh](#bắt-đầu-nhanh)) |
| `na-hook ui` | Danh sách mọi dự án và tiến độ dịch ngay trong terminal (xem [`na-hook ui`](#xem-mọi-dự-án-trong-terminal-na-hook-ui)) |
| `na-hook project init / status / refresh / agents` | Dự án Việt hóa (xem [Tạo dự án](#3-tạo-dự-án-cho-game)) |
| `na-hook translate edit / review / import / ai / machine` | Sửa, duyệt, nhập bản dịch; xuất lô cho AI; dịch máy Hy-MT (`--check` để kiểm tra) |
| `na-hook mt setup [--status] [--yes]` | Cài Ollama + model Hy-MT cho dịch máy offline (hỏi trước khi cài) |
| `na-hook nikke …` | Lệnh riêng NIKKE PC (`na-hook nikke --help`) |

Mở app sẽ tự `/scan` thư mục đó, in engine/arch/runtime, rồi vào REPL:

```
fg> /help
```

### Lệnh trong REPL (`/ <command>`)

#### Phân tích tĩnh (không cần chạy game, không cần Frida)

| Lệnh | Ý nghĩa |
|---|---|
| `/scan [path]` | Nhận diện engine/runtime/arch |
| `/profile [path] [--json]` | **Hồ sơ game đầy đủ**: scan + import table của exe chính + file data lớn + gợi ý lệnh tiếp theo. `--json` = JSON thuần, đưa thẳng cho AI |
| `/info` | Xem lại kết quả scan |
| `/files [subdir]` | Liệt kê file theo size (tìm file data) |
| `/inventory [path] [--refresh]` | Quét/thu inventory game (cached scan → summary + preview file lớn nhất); MCP `game_inventory` là giao diện JSON có lọc/paging |
| `/pe <file>` | Info PE + bảng import (hiện `lua_*`, `mono*`) |
| `/strings <file> [minlen]` | Trích chuỗi ASCII/UTF16 từ bất kỳ file nào |

#### Động (Frida)

| Lệnh | Ý nghĩa |
|---|---|
| `/attach <name\|pid> [--elevated]` | Attach vào tiến trình đang chạy (`--elevated`: helper UAC, chỉ game offline) |
| `/spawn <exe> [args] [--elevated]` | Khởi động game với Frida inject (tạm dừng; `--elevated`: helper UAC) |
| `/resume` | Chạy tiếp sau spawn + hook |
| `/stop` · `/detach` | Kết thúc phiên target (`/stop` kill game đã spawn; `/detach` không kill) + đóng helper — dùng trước khi đổi target |
| `/modules` | Liệt kê module của tiến trình |
| `/hook <unity\|lua\|unity_mono\|unreal\|godot\|generic\|tag_detect\|auto>` | Nạp hook capture (thay hook capture cũ, không ảnh hưởng bản dịch đang inject) |
| `/hook_exports <n1,n2,...> [--arg N] [--enc ansi\|utf16]` | Hook export tùy ý theo tên (điểm mở rộng). `--arg` đếm từ 0. `--enc ansi` thực chất đọc **UTF-8** (đúng với ASCII; text theo code page Windows như CP1252/CP1258 có dấu sẽ bị lỗi) — hàm `*W` dùng `utf16` |
| `/list_hooks` | Liệt kê tất cả hook scripts có sẵn |

#### Dịch

| Lệnh | Ý nghĩa |
|---|---|
| `/export <file> [--from captures\|untranslated\|<tr.json>] [--lang vi]` | `.json`: tạo/mở rộng file dịch (**merge**, giữ nguyên `value` đã dịch). `.csv` / `.po`: cho người dịch. `.tsv`: bảng dịch của runtime native (cần `--from <tr.json>`); `--from` nhận cả `untranslated.txt` |
| `/validate <tr.json>` | Kiểm tra placeholder/tag, key trùng, tiến độ dịch |
| `/import <file> [--tr tr.json]` | Nhập lại CSV / PO người dịch đã điền, hoặc file kết quả `.json` của người duyệt |
| `/review_html [out.html] [--only unreviewed] [--tr tr.json]` | Xuất **một file HTML** để người khác duyệt (không cần na-hook) |
| `/project_captures [captures\|untranslated\|untranslated.txt]` | Đưa chuỗi bắt lúc chạy game vào bản dịch của project |
| `/editor` | Mở trang sửa bản dịch của project, hỗ trợ OCR và tùy chọn Hook cho phiên offline đủ điều kiện |
| `/inject <tr.json> [utf8\|utf16] [--font "<tên font OS>"] [--no-tmp]` | Validate rồi inject (Frida). Hook capture vẫn chạy song song. `--font`: bật (tuỳ chọn) ghi đè font tiếng Việt lúc chạy |
| `/translate <tr.json>` | = `/inject <file> utf8` |
| `/untranslated [n]` | Chuỗi game đã hiển thị trong lúc inject nhưng chưa có bản dịch |
| `/fonts [dir] [--refresh]` | Kiểm tra font của game có đủ 134 chữ cái tiếng Việt không: font rời .ttf/.otf/.ttc **và** font đóng gói trong asset Unity (cần Python + UnityPy). `--refresh` quét lại |
| `/unity_extract [path]` | Unity: đọc text từ asset (UnityPy) → `translations.json` |
| `/unreal_extract [--aes KEY]` · `/unreal_import [culture]` · `/unreal_build [culture]` · `/unreal_mount` | Unreal: `.locres` → dịch → patch pak → mount ảo |
| `/native [--exe X] [--tr tr.json]` | Sinh runtime native (launcher + DLL) — chơi không cần Frida |

> Đường dẫn có dấu cách: đặt trong ngoặc kép, ví dụ `/inject "D:\Games\Ten Game\translations.json"`.

#### Xuất dữ liệu / tìm kiếm

| Lệnh | Ý nghĩa |
|---|---|
| `/log [n]` | Xem n chuỗi bắt được gần nhất |
| `/search <pattern>` | Tìm trong dữ liệu đã bắt (regex/substring) |
| `/dump <out.txt>` | Xuất ra TSV: `fn \t text` |
| `/events [n]` | Log info/error của hook |

`/help` · `/quit`

Xuất cho team / cộng đồng:

```bash
fg> /export translations.csv --from translations.json     # Excel / Google Sheets (UTF-8 BOM)
fg> /export translations.po --from translations.json --lang vi   # Crowdin / Weblate / POEditor
```

### MCP server

na-hook có sẵn **MCP server** (stdio, zero dependency) — mọi AI agent nói được Model Context Protocol đều điều khiển na-hook trực tiếp. Người dùng chỉ cần nói với AI bằng ngôn ngữ tự nhiên.

```bash
na-hook mcp                    # chạy MCP server (stdio)
# hoặc: node bin/na-hook-mcp.js
# env NA_HOOK_DIR = thư mục game mặc định; NA_HOOK_WORKDIR = thư mục dự án
```

#### Cấu hình cho client

Tự động (khuyến nghị) — chạy được cả trong terminal lẫn do agent tự gọi:

```powershell
na-hook mcp-config --list                       # agent phát hiện trên máy + lệnh MCP sẽ ghi (--json cho agent)
na-hook mcp-config                              # terminal: chọn từ danh sách; trong agent: tự nhận agent đang gọi
na-hook mcp-config --agent codex                # một agent, không hỏi
na-hook mcp-config --agent claude-code,vscode   # nhiều agent
na-hook mcp-config --agent all                  # mọi agent phát hiện được
na-hook mcp-config --project .                  # cấu hình cấp project cho mọi agent có (thêm --agent để chọn)
na-hook mcp-config --agent cursor --dry-run     # xem sẽ ghi gì, không ghi
na-hook mcp-config --agent codex --print        # chỉ in đoạn cấu hình để tự dán
na-hook mcp-config --agent cursor --cmd node "D:\tools\na-hook\bin\na-hook-mcp.js"
```

| `--agent` | File cấu hình (user) | Cấp project (`--project`) |
|---|---|---|
| `claude-code` | qua `claude mcp add --scope user` (an toàn khi Claude Code đang chạy); không có CLI thì sửa `~/.claude.json` | `.mcp.json` |
| `codex` | qua `codex mcp add`; không có CLI thì sửa `~/.codex/config.toml` (`[mcp_servers.na-hook]`) | `.codex/config.toml` |
| `claude-desktop` | `%APPDATA%\Claude\claude_desktop_config.json` — cả bản Microsoft Store (`%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude`) | — |
| `vscode` | `%APPDATA%\Code\User\mcp.json` (khóa `servers`) | `.vscode/mcp.json` |
| `cursor` | `~/.cursor/mcp.json` | `.cursor/mcp.json` |
| `opencode` | `~/.config/opencode/opencode.json` | `opencode.json` |
| `gemini` | `~/.gemini/settings.json` | `.gemini/settings.json` |
| `windsurf` | `~/.codeium/windsurf/mcp_config.json` | — |

- Lệnh ghi vào cấu hình mặc định là `node <đường dẫn tuyệt đối tới bin/na-hook-mcp.js>` (không phụ thuộc shim `na-hook.cmd` trong PATH). Chạy qua `npx` thì ghi `cmd /c npx -y na-hook mcp` trên Windows (npx là file `.cmd`, client không chạy thẳng được).
- File cũ được backup thành `*.na-hook.bak`; file có comment (JSONC) **không bị sửa**, chỉ in đoạn cần dán. Thoát mã `2` + gợi ý `--agent` khi không có terminal để hỏi; `--json` cho kết quả máy đọc được.
- Sửa xong phải **khởi động lại agent** (hoặc mở phiên mới).

Thủ công:

**Claude Desktop / Cursor / Gemini / Windsurf** (`mcpServers`):
```json
{ "mcpServers": { "na-hook": { "command": "node", "args": ["<đường-dẫn>/bin/na-hook-mcp.js"] } } }
```
**Claude Code CLI**: `claude mcp add --scope user na-hook -- node "<đường-dẫn>/bin/na-hook-mcp.js"`

**Codex** (`~/.codex/config.toml`) — hoặc `codex mcp add na-hook -- node "<đường-dẫn>/bin/na-hook-mcp.js"`:
```toml
[mcp_servers.na-hook]
command = "node"
args = ["<đường-dẫn>/bin/na-hook-mcp.js"]
```

**VS Code** (`mcp.json`):
```json
{ "servers": { "na-hook": { "type": "stdio", "command": "node", "args": ["<đường-dẫn>/bin/na-hook-mcp.js"] } } }
```

**opencode** (`opencode.json`):
```json
{ "mcp": { "na-hook": { "type": "local", "command": ["na-hook", "mcp"], "enabled": true } } }
```

**Hermes / client MCP khác**: mọi client hỗ trợ transport **stdio** đều dùng cùng cấu hình `command + args` ở trên.

#### Tools (59)

Tool lỗi (chưa attach, file sai, validate fail…) trả `isError: true` để agent biết dừng lại.

**Dự án và khảo sát game**

| Tool | Ý nghĩa |
|---|---|
| `project_list` {} | Các dự án có trên máy, kèm game và tiến độ. Nói "dịch tiếp NIKKE" thì agent tìm ở đây trước, không hỏi lại thư mục game |
| `project_init` {game_dir?, project_dir?, exe?} | Tạo project cho game, hoặc mở lại project có sẵn (chỉ cần `project_dir`), và gắn phiên MCP vào đó. Game đã có project thì mở lại project đó |
| `project_status` {} · `project_refresh` {sources?} | Project đang dùng, game đã gắn, đầu ra; làm mới inventory khi game đổi |
| `project_import_from` {from, apply?} | Nâng cấp từ project tạo bằng bản na-hook cũ: chép bản dịch, quyết định duyệt, glossary, `translation-guide.md` và bản sao lưu NIKKE sang project hiện tại (khớp theo id rồi theo câu gốc, không ghi đè, không tự duyệt). Mặc định xem trước; báo `old_project_deletable` khi đã xóa được project cũ |
| `project_update` {locale?, apply?} | Xem trước nguồn bản địa hóa đã đổi, hoặc trích xuất và gộp bản cập nhật cho một locale đã cấu hình |
| `game_profile` {dir?} | **Bắt đầu bằng tool này** — hồ sơ game + gợi ý bước tiếp theo |
| `game_inventory` {dir?, refresh?, offset?, limit?, kind?, extension?, name_contains?, min_size?, sort?} | Quét game (một lần + cache) → manifest toàn bộ file (bên ngoài game folder) → JSON **giới hạn + có lọc/paging** + `highlights`/`errors` |
| `scan` {dir?} | Nhận diện engine/runtime/arch nhanh |
| `list_files` {subdir?} | File theo size (tìm file data) |
| `pe_info` {file} | PE header + import table (highlight `lua_*`, `mono*`) |
| `extract_strings` {file, minlen?} | Trích chuỗi ASCII/UTF16 từ file bất kỳ |
| `font_check` {dir?, refresh?} | Độ phủ chữ tiếng Việt của font trong thư mục game (font rời + font đóng gói trong asset Unity; cần UnityPy); `refresh:true` quét lại |

**Trích xuất bằng file**

| Tool | Ý nghĩa |
|---|---|
| `project_extract` {source?, aes_key?, culture?} | Trích chữ vào project: RPG Maker MV/MZ, Ren'Py (.rpyc/.rpa/.rpy), Unity (UnityPy), Unreal (.locres, có key AES), hoặc một file JSON |
| `unity_extract` {path?, translation_file?} | Unity: đọc TextAsset/MonoBehaviour bằng UnityPy → merge vào `translations.json` |
| `unreal_extract` {aes_key?} | Unreal: tách `.locres` từ pak (repak) vào thư mục làm việc |
| `unreal_import` {culture?, translation_file?} | Unreal: `.locres` của một culture → `translations.json` |
| `unreal_build` {culture?, translation_file?} | Unreal: `.locres` đã dịch → `zz_na-hook_P.pak` (thư mục làm việc) |

**Dịch, sửa và duyệt**

| Tool | Ý nghĩa |
|---|---|
| `translation_batch` {translation_file, limit?, offset?, only?, query?} | Lô entry (JSON) kèm ngữ cảnh câu trước/sau, tag bắt buộc, thuật ngữ glossary, gợi ý độ dài, trạng thái duyệt. `only`: `untranslated` (mặc định), `flagged` (lỗi/cảnh báo hoặc nguồn đổi/mất), `needs_review` (nguồn đã đổi), `unreviewed`, `changes_requested`, `approved`, `machine_drafts`, `all`; `query`: tìm chuỗi; `source`: đúng một nguồn; `locator`: đúng một dòng, hoặc cả cảnh khi kết thúc bằng `*` |
| `translation_apply` {translation_file, entries, glossary?, revision?} | Ghi bản dịch vào file (client không ghi file được vẫn dùng được); entry sai placeholder bị **từ chối** và báo lại; glossary được lưu trong file và kiểm tra trên mọi entry. Không nhận quyết định duyệt |
| `translation_machine` {all?, save?, limit?, offset?, source?, query?, check?} | Dịch máy offline Hy-MT Anh → Việt cho dòng chưa dịch (chỉ trong project). `save:true` lưu bản nháp, không duyệt; `check:true` chỉ kiểm tra server |
| `mt_setup` {confirm?, model?} | Xem kế hoạch / trạng thái cài Ollama + Hy-MT; `confirm:true` (sau khi người dùng đồng ý) chạy cài nền |
| `translation_guide` {content?, expected_hash?} | Đọc hoặc ghi `translation-guide.md` của dự án: bảng nhân vật (giới tính, vai trò), cặp xưng hô, giọng văn, nhân vật chờ người dùng xác nhận. Ghi cần `expected_hash` của lần đọc trước (sai → `GUIDE_CONFLICT`); tối đa 12 KiB. Mọi lô `translation_batch` của dự án đều trả kèm hướng dẫn này (trường `guide`) |
| `translation_editor` {stop?} | Mở (hoặc dùng lại) trang sửa/duyệt cục bộ, trả URL `http://127.0.0.1:<port>/`. Trang tắt khi MCP server dừng; người dùng tự mở lại bằng `na-hook translate edit --project <dir>` |
| `translation_review_export` {out_file?, only?, query?, translation_file?} | Xuất một file `.html` độc lập để người khác duyệt, không cần na-hook |
| `translation_import` {file, translation_file?} | Nhập file kết quả duyệt `.json`, hoặc CSV / PO người dịch đã điền |
| `export_translations` {out_file, source?, format?, language?} | Tạo/merge `translations.json`, hoặc xuất CSV / PO / proxy TSV |
| `validate_translations` {translation_file} | Kiểm tra placeholder/tag + tiến độ (lỗi → `isError`) |
| `translate_get_info` {translation_file} | Alias của `validate_translations` |

**Dịch lúc chạy (Frida, runtime native)**

| Tool | Ý nghĩa |
|---|---|
| `frida_attach` {target, elevated?} | Attach vào process đang chạy (`elevated:true`: helper UAC, chỉ khi người dùng yêu cầu) |
| `frida_spawn` {exe, args?, elevated?} | Chạy game với Frida (tạm dừng; `elevated:true`: helper UAC) |
| `frida_resume` {} | Chạy tiếp sau spawn + hook |
| `frida_stop` {} | Kết thúc phiên target (kill game đã spawn, detach nếu attach) + đóng helper — bắt buộc trước khi đổi target |
| `frida_detach` {} | Detach **không kill game** + đóng helper; captures/misses vẫn đọc được |
| `list_modules` {} | Module đã load |
| `load_hook` {target} | Hook capture: `unity` / `lua` / `unity_mono` / `unreal` / `godot` / `generic` / `tag_detect` / `auto` |
| `hook_exports` {names, arg?, enc?} | Hook export tùy ý theo tên |
| `get_captures` {limit?, source?} | Chuỗi đã bắt; `source: "untranslated"` = chuỗi chưa có bản dịch khi đang inject |
| `search_captures` {pattern} | Tìm trong capture (regex/substring) |
| `dump_captures` {out_file} | Xuất TSV thô `fn⇥text` |
| `project_import_captures` {source?} | Đưa chuỗi bắt lúc chạy (`captures`, `untranslated`, hoặc `untranslated.txt` của runtime native) vào bản dịch của project |
| `translate_inject` {translation_file, font?, font_tmp?} | Validate + inject (Frida); gọi lại để nạp bản dịch mới. `font`: bật ghi đè font tiếng Việt (RAM-only, Windows, game inject được); `font_tmp:false` tắt phần TMP. Dòng sai placeholder hoặc Cần sửa bị bỏ qua (game giữ chữ gốc) và được liệt kê, kèm cách hoàn tác |
| `translate_list_hooks` {} | Liệt kê hook capture |
| `unreal_mount` {pak?} | Unreal: mount ảo patch pak (sau `frida_spawn`, trước `frida_resume`) |
| `native_build` {exe?, translation_file?} | Sinh/làm mới runtime native (launcher + DLL) để chơi không cần Frida; trả `left_out` (dòng bị bỏ) và `rollback` |

**Bản vá và bộ cài**

| Tool | Ý nghĩa |
|---|---|
| `release_prepare` {font?, icon?, require_approved?, package_installer?} | Luồng bản vá bằng file sau khi dịch: dựng lại bản vá, chạy preflight, và (với `package_installer:true`) tạo bộ cài Windows; trả `installer_path` |
| `patch_build` {font?, require_approved?} | Dựng `release/patch` từ bản dịch (bỏ dòng Cần sửa; `require_approved` chỉ lấy dòng Đã duyệt): JSON RPG Maker (+ font), `zz_na_hook_vi.rpy` Ren'Py (+ font), `~mods/zz_na-hook_P.pak` Unreal. Dòng sai placeholder bị bỏ (giữ chữ gốc) thay vì làm hỏng cả build; `by_source` liệt kê theo từng file id các dòng bị giữ lại và lý do, `rollback` nói cách hoàn tác |
| `subs_export` {out_file?, approved_only?, title?, game_version?} | Xuất bản dịch thành file phụ đề cho ScreenTrans, không đụng tới file game |
| `site_build` {adopt?, images?} | Tạo hoặc cập nhật trang web tiến độ trong `website/`, chưa đăng gì |
| `site_images` | Tìm ảnh bìa và biểu tượng trong file game |
| `site_publish` {confirm?, repo?, version?, installer?, no_installer?, use_existing?} | Xem trước rồi đăng trang và bộ cài lên GitHub; chỉ đăng khi có mã xác nhận |
| `site_unpublish` {confirm?} | Xem trước rồi gỡ trang và bộ cài xuống |
| `patch_preflight` {proxy?, observed?} | Kiểm tra đường dẫn bản vá và hash tệp gốc; ghi điều người thử thấy trên bản sao game để đánh dấu bản vá này đã kiểm chứng |
| `proxy_template` {dll?} | Tạo `adapter/`: runtime na-hook dạng DLL proxy (mặc định version.dll) chuyển tiếp mọi export về System32 |
| `proxy_build` {recipe} | Biên dịch adapter (native: Visual Studio C++; managed: csc) |
| `proxy_evidence` {file, observed} | Ghi bằng chứng người chơi thử đã thấy chữ dịch (chỉ sau khi người dùng xác nhận) |
| `proxy_verify` {file} | Đối chiếu DLL với bằng chứng + phiên bản game, chọn để đóng gói |
| `release_package` {proxy?, icon?, require_approved?} | Tạo bộ cài `release/na-hook-<id>.exe` (chọn thư mục game, Cài đặt / Gỡ cài đặt; không phải launcher, người chơi vẫn mở game bằng exe gốc). Project NIKKE: không cần tham số, tạo `release/NIKKE-Viet-hoa-<ngày>.exe` |
| `nikke_extract` {} | NIKKE PC: đọc bảng locale tiếng Anh từ cache đã tải vào `story/locale.sqlite3` (cần Python 3.11+ và PyCryptodome); từ chối khi game còn bản vá tiếng Việt của na-hook |
| `nikke_import` {tables?} | NIKKE PC: gộp các bảng locale vào bản dịch của project (mặc định: tất cả); dòng đổi → `needs_review`, dòng mất → `source_missing` |
| `nikke_apply` {tables?, apply?} | NIKKE PC: mặc định chỉ kiểm tra; `apply:true` cùng `accept_ban_risk:true` cài các bảng đã dịch qua `sqlite3.dll` trung gian (có rủi ro khóa tài khoản). Báo theo từng bảng, kèm id các dòng bị giữ lại; bảng lỗi bị bỏ, bảng khác vẫn áp |
| `nikke_restore` {} | NIKKE PC: trả lại `sqlite3.dll` gốc và xóa các bảng đã dịch; cũng gỡ được bản sửa catalog của na-hook 0.11.19 trở về trước |
| `proxy_import` {file?, format?, swap?, apply?} | Game đã cài sẵn bản Việt hóa dạng DLL proxy/plugin: không có file thì liệt kê file bản dịch trong thư mục game (na-hook-translations.tsv, untranslated.txt, XUnity, TSV/CSV/JSON); có file thì xem trước, `apply:true` mới ghi: điền dòng chưa dịch, thêm câu project chưa có, báo xung đột (không ghi đè), không tự duyệt. Không đọc được bản dịch nhúng trong DLL |

#### Game inventory (`game_inventory`)

- Quét game thành **manifest toàn bộ file** (regular files + symlinks không follow + directories + per-kind/extension stats + errors), ghi `inventory.json` vào thư mục làm việc của game (ngoài game folder — `NA_HOOK_WORKDIR`), rồi trả JSON **có giới hạn byte budget** (mặc định 160000) gồm `files` (trang), `summary`, `highlights`, `errors`, `total`, `offset`, `count`, `next_offset`, `truncated`, `manifest_file`.
- Cache: `App` giữ **một snapshot** cho game root đã resolve (khóa cục bộ, case-insensitive trên Windows). Query filter/paging chỉ trên snapshot đã cache; `refresh: true` thì quét lại. Filter: `kind` (case-insensitive), `extension` (dot tùy chọn, case-insensitive), `name_contains` (substring, case-insensitive), `min_size` (tính cả). Sắp xếp: `size_desc` (mặc định), `path`, `name`, `mtime_desc` (relative path là tie-breaker).
- REPL: `/inventory [path] [--refresh]` in tổng file/byte/error + preview file lớn nhất; MCP giữ giao diện JSON có lọc/paging.
- Symlink/junction: không follow, được ghi nhận với `kind: "symlink"` (không lồng vào mục đích).
- Hai công cụ này độc lập: `game_profile` (engine detection) không dùng snapshot inventory.

#### Ví dụ hội thoại

> **Bộ cài cho game offline**: *"Việt hóa game RPG Maker ở D:\Games\X và đóng gói bộ cài"* → `project_status` (chưa có project) → `project_init {game_dir}` → `game_profile` → `project_extract` → vòng `translation_batch`/`translation_apply` → `translation_editor` (AI đưa bạn URL và lệnh tự mở để duyệt) → `translation_batch {only:"changes_requested"}` → sửa → `release_prepare {package_installer:true}` (đọc `stale`, `long_messages`, `game_fonts`, `review`) → AI đưa bạn đường dẫn `installer_path`.
>
> **Sửa giữa chừng**: *"Khoan, mở trang sửa bản dịch cho tôi"* → `translation_editor` → AI đưa URL + `na-hook translate edit --project <dự án>`, tạm dừng ghi tới khi bạn bảo tiếp.
>
> **Duyệt từ xa**: *"Gửi bản dịch cho bạn tôi duyệt"* → `translation_review_export {only:"unreviewed"}` → bạn gửi file `.html` → bạn ấy gửi lại `.json` → `translation_import {file}`.
>
> **Project trên máy khác**: *"Dịch tiếp NIKKE trên máy của Huy"* → `project_list` (mục `on_other_computers`) → `project_init {project_dir:"remote:…"}` → vòng `translation_batch`/`translation_apply`.
>
> **Unreal**: *"Dịch game UE5 này"* → `project_init` → `project_extract {aes_key?}` → vòng `translation_batch`/`translation_apply` → `release_prepare`. Muốn thử nhanh trong RAM: `unreal_extract` → `unreal_import` → … → `unreal_build` → `frida_spawn` → `unreal_mount` → `frida_resume`.
>
> **Đọc file không ra chữ** (sau khi bạn đồng ý dùng Frida): `frida_spawn` → `load_hook` → `frida_resume` → **nhờ bạn chơi qua nội dung** → `get_captures` → `project_import_captures` → dịch → `translate_inject` → bạn kiểm tra trong game → `get_captures {source:"untranslated"}` → lặp lại.
>
> **Không cần Frida khi chơi thử**: *"Cho tôi bản chơi được không cần Frida"* → `native_build` → bạn chạy `build.bat` rồi `play.bat`.

### Định dạng bản dịch và placeholder

Điền `value`, **giữ nguyên mọi tag/placeholder** có trong `key`:

```json
{ "strings": [
  { "key": "The clock has stopped.", "value": "Đồng hồ đã dừng lại." },
  { "key": "Score: %d", "value": "Điểm: %d" },
  { "key": "[color=red]Warning[/color]", "value": "[color=red]Cảnh báo[/color]" },
  { "key": "<b>{0}</b> joined", "value": "<b>{0}</b> đã tham gia" }
]}
```

- Với AI agent qua MCP: vòng `translation_batch` → dịch → `translation_apply` (glossary nằm trong `translations.json`, mục `glossary`). Entry sai placeholder bị từ chối, agent gửi lại riêng các entry đó.
- Token được kiểm tra: `{0}` `{0:N0}` `{name}`, printf (`%s` `%d` `%.2f` `%1$s` `%%`), `\n` `\t`, BBCode (`[b]`, `[color=…]`, `[/color]`), rich text/HTML (`<color=…>`, `</size>`, `<br/>`, Unreal `</>`).
- Thiếu/thừa placeholder = **lỗi** (có thể làm game crash khi format); tag markup, xuống dòng, bản dịch quá dài = cảnh báo.
- **Chuỗi động**: key có placeholder là *template*. `"Score: %d" → "Điểm: %d"` sẽ dịch luôn `Score: 120` → `Điểm: 120`; `"{0} joined {1}"` khớp `Alice joined Team 2`. Hỗ trợ `%d %i %u %x %f %s %c`, `%1$s` (vị trí), `%%`, `{0}`, `{name}`. Khớp chính xác được ưu tiên trước template.

---

## Lưu ý an toàn & giới hạn

- **Không ghi vào thư mục game**: mọi file (bản dịch, dump, pak, project native, log) ở `~/.na-hook/games/<game>` hoặc thư mục project (`NA_HOOK_WORKDIR`); na-hook từ chối ghi vào thư mục game. Chỉ **bộ cài** ghi vào game, khi người chơi bấm Cài đặt, và gỡ được. Ngoại lệ có chủ đích: `na-hook nikke apply --accept-ban-risk` thay `sqlite3.dll` của NIKKE theo yêu cầu, giữ bản gốc và gỡ được bằng `nikke restore`.
- **Game online / có anti-cheat** (EAC, BattlEye, Vanguard…): Frida inject, runtime native và DLL proxy có thể bị phát hiện và **khóa tài khoản**. Agent sẽ cảnh báo và hỏi bạn trước khi làm. Đường dịch bằng tệp (bản vá + bộ cài) không đụng vào tiến trình game.
- **Thử bản vá trên bản sao của game**, không thử trực tiếp vào thư mục game gốc (bộ cài cần thư mục gốc còn nguyên để đóng gói đúng).
- **Font**: font thiếu chữ tiếng Việt → ô vuông. `/fonts` cho biết font nào thiếu (cả font đóng gói trong asset Unity); thử `--font` khi inject. RPG Maker / Ren'Py: `patch build --font`. Font Unreal và font Unity trong bộ cài chưa được ghi đè.
- Unity IL2CPP bị làm rối export `il2cpp_*` → hook không tìm được hàm (báo `NONE`).
- Unreal: pak mã hoá cần khoá AES; game bật kiểm tra chữ ký pak có thể từ chối patch pak.
- Runtime native: launcher phải cùng kiến trúc với game (project sinh theo 32/64-bit của exe).

---

## Cho người phát triển

**App desktop:** mã nguồn của [na-hook Studio](#app-na-hook-studio) nằm trong [`app/`](app/README.md), kèm cách tự dựng app và bộ cài.

### Cấu trúc project

```
bin/na-hook.js, bin/na-hook-mcp.js   # entry CLI / MCP server
bin/na-hook-plugin-mcp.js # entry MCP của plugin Claude Code (ưu tiên na-hook cài global → npx → bản trong plugin)
bin/na-hook-helper.js     # entry helper UAC nội bộ (chỉ đọc JSON config, không tương tác)
.claude-plugin/           # plugin.json + marketplace.json (plugin Claude Code: MCP + skill)
src/cli/
  cli.js                  # REPL + lệnh /..., play, project, package, setup (không bao giờ ghi vào thư mục game)
  agent-setup.js          # mcp-config / skills install: nhận diện agent, ghi JSON/TOML, gọi claude/codex CLI, copy skill
  autocomplete.js         # gợi ý + tab-complete lệnh REPL
  tui.js, tui-screen.js   # na-hook ui: chuột/phím, vẽ màn hình + vùng bấm
src/mcp/mcp-server.js     # MCP server (stdio, 59 tools)
src/core/                 # phần dùng chung cho mọi game/engine
  detect.js, profile.js, routes.js  # nhận diện engine, hồ sơ game, hướng dịch theo engine
  project.js, project-translation.js, project-skill.js, project-update.js, project-extractor.js
                          # project Việt hóa: gắn game, bản dịch theo id/revision, skill riêng, cập nhật nguồn
  project-registry.js     # danh sách dự án (~/.na-hook/projects.json) + tiến độ dịch cho na-hook ui
  translation-guide.js    # translation-guide.md của dự án (mẫu ở core/templates/), đi kèm mọi lô dịch
  agents-file.js          # AGENTS.md + CLAUDE.md của dự án: quy tắc cho AI dịch, giữ nguyên phần bàn giao
  translation-store.js, translate.js  # translations.json: export/merge, CSV/PO/TSV, validate, batch/apply, glossary
  review.js               # file review .html độc lập; nhập lại CSV / PO / kết quả duyệt
  inventory.js            # game_inventory: quét 1 lần + cache, manifest ngoài game folder, JSON giới hạn
  pe.js, fonts.js         # PE import/export table; cmap TTF/OTF/TTC (font tiếng Việt)
  template-match.js       # template cho chuỗi động (Frida + Node)
src/engines/              # game offline: xử lý theo engine
  rpgmaker.js, renpy.js   # RPG Maker MV/MZ, Ren'Py: trích xuất + áp bản dịch vào tệp
  unreal.js, locres.js    # Unreal: repak, .locres đọc/ghi (Legacy → Optimized_CityHash64_UTF16), patch pak
src/games/                # code riêng từng game
  index.js                # danh sách adapter game cho release
  nikke/                  # NIKKE: nikke.js (lệnh na-hook nikke), nikke-locale.js, nikke-python.js (tìm/tạo Python), nikke-proxy.js (cài/gỡ), proxy/ (sqlite3.dll trung gian: mã C, .def, build.js)
  reverse1999/            # Reverse:1999: reverse1999.js (định dạng dữ liệu), adapter.js (patch/release)
src/runtime/              # chạy cùng game: Frida, helper UAC, DLL native
  frida-ctrl.js           # Frida: 3 script slot (capture, inject, mount)
  elevated-ctrl.js        # broker + remote controller (ElevatedFridaCtrl) cho helper UAC
  elevated-helper.js      # helper UAC: net server 1 client, dispatch allowlist, launcher PowerShell RunAs
  elevated-protocol.js    # frame JSON newline, handshake token timing-safe, allowlist op + mount policy
  native-gen.js           # sinh project runtime native (launcher + DLL)
  native/                 # nahook_rt.cpp, nahook_launch.cpp, nahook_proxy.cpp, template_match.inc (C++)
  native/installer/       # bộ cài người chơi (C# WinForms): InstallerForm, InstallTransaction, GameIconReader
  vendor/minhook/         # MinHook (BSD-2)
  hooks/
    unity_text.js         # Unity UI text (IL2CPP + Mono): setters + OnEnable — /hook unity, inject
    unreal_mount.js       # Unreal mount ảo (kernel32/kernelbase file API)
    inject_text.js        # inject: Lua, mono_string_new*, GDI *W (+ unity_text)
    lua.js, unity_mono.js, tag_detect.js, generic.js, unreal.js, godot.js
src/release/              # đóng gói bản Việt hóa
  patch-build.js          # dựng release/patch (RPG Maker, Ren'Py, Unreal, Unity) + kiểm tra font
  package-release.js      # manifest + biên dịch bộ cài .exe (csc)
  proxy-template.js, release.js, release-route.js  # mẫu DLL proxy (adapter/), bằng chứng thử nghiệm, xác minh DLL + phiên bản game
  subs-export.js, subs-text.js  # file phụ đề cho ScreenTrans: chọn dòng, bỏ markup, tên + phiên bản game
  game-installer.js       # bộ cài thử nghiệm có thể gỡ cho game
src/site/                 # trang web cho người chơi
  progress.js, layouts.js # đếm tiến độ, chia nhóm theo loại game (NIKKE: src/games/nikke/nikke-site.js)
  content.js, build.js, template/  # chữ mặc định + config.js, dựng trang, file mẫu
  images.js, images.ps1   # tìm và thu nhỏ ảnh trong game (.rpa, Unity: src/py/site_images.py)
  github.js, publish.js   # gọi git/gh, xem trước, đăng, gỡ
src/remote/               # dịch project nằm trên máy khác
  wire.js, code.js        # gói tin mã hoá, mã kết nối
  server.js, operations.js  # máy giữ project: nhận kết nối, các việc được phép
  client.js, project.js, mcp.js  # máy dịch: gọi sang, trang sửa, tool MCP
  share.js, tunnel.js, store.js  # Wi-Fi / Cloudflare / địa chỉ riêng, danh sách và mã đã lưu
src/translation/machine-translation.js  # dịch máy offline (Hy-MT)
src/translation/hy-mt.js       # client server Hy-MT cục bộ
src/translation/mt-setup.js    # cài Ollama + model Hy-MT
src/editor/               # trang sửa + duyệt bản dịch (na-hook translate edit; cũng là giao diện của file review .html)
src/py/                   # script Python (gọi lẫn nhau theo tên nên để chung một thư mục)
  unity_extract.py        # UnityPy: TextAsset / MonoBehaviour -> chuỗi cần dịch
  unity_write.py          # UnityPy: ghi bản dịch vào bản sao của tệp asset (gọi từ src/engines/unity.js)
  renpy_extract.py        # Ren'Py: đọc .rpyc / .rpa / .rpy (unpickler giới hạn, không chạy code game)
  nikke_nkdb.py, nikke_patch.py, extract_story.py, morimens_extract.py
  nikke_header_probe.py   # phép thử độc lập: NIKKE có nhận catalog chỉ đổi bộ đếm header (docs/nikke-catalog-probe.md)
src/skills/               # bộ skill cho agent: game-translation-workflow (điểm vào), game-discovery, game-text-extraction,
                          # game-runtime-capture, game-translation-review-release, na-hook-setup,
                          # game-nikke, game-reverse1999 (skill riêng từng game)
test/                     # structure (lưới an toàn cấu trúc: export, đường dẫn, gói npm), agent-setup (mcp-config/skills/plugin), smoke, translate, inject (Frida/IL2CPP/Mono/kernel32 giả lập), inventory, workflow (+MCP),
                          # unreal (repak giả hoặc thật), unity-extract + unity-write (Python), native-cpp (C++ vs JS + build MinGW),
                          # project-*, rpgmaker, renpy, unreal-release, proxy-template, release, installer,
                          # packaged-release (biên dịch + chạy bộ cài thật), mcp-release (luồng MCP tới bộ cài)
                          # elevated (chạy riêng: node test/elevated.js — protocol/helper/broker/App + UAC launcher giả lập)
```

Chạy test: `npm test` (thêm `python -B test/nikke_patch.py` và `python -B test/nikke_header_probe.py` như CI). Quy trình bảo trì: [`docs/project-maintenance.md`](docs/project-maintenance.md).

### Phát hành bản mới (maintainer)

```bash
# 1. Sửa code trên main, push lên GitHub
git add . && git commit -m "feat: ..." && git push origin main

# 2. Tag version mới (semver, lớn hơn version hiện tại trong package.json)
git tag vX.Y.Z
git push origin vX.Y.Z

# → GitHub Actions tự chạy:
#    - Build na-hook.zip + tạo GitHub Release
#    - Bump package.json version từ tag
#    - Publish lên npm qua OIDC Trusted Publishing (không cần token)
```

> **Workflow:** [`.github/workflows/release.yml`](.github/workflows/release.yml) — push tag `v*.*.*` trigger tự động publish. Không cần cài đặt secret `NPM_TOKEN`, dùng GitHub OIDC + npm Trusted Publishing (native, bảo mật hơn). Release kèm `na-hook.zip` để script `install.ps1` / `install.sh` tải về.

---

## License

- **na-hook**: MIT (xem `LICENSE`)
- **Thư viện bên thứ ba**: xem [`THIRD-PARTY.md`](THIRD-PARTY.md). Lưu ý quan trọng: **Frida** là *LGPL-2.0 WITH WxWindows-exception-3.1* (dual: commercial) — na-hook chỉ **nạp nó ở runtime qua npm, không sửa đổi, không phân phối lại**, nên code MIT của na-hook không bị ảnh hưởng bởi copyleft.
