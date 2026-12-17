# Tổ chức lại thư mục `src/` (issue #34)

## Mục đích

`src/` có 38 file JS nằm cùng một cấp. Code dùng chung, code riêng từng game, code theo engine, runtime (Frida/DLL) và đóng gói phát hành trộn lẫn nhau, nên khó tìm và khó quản lý. Mục tiêu là chia thư mục theo vai trò để người đọc biết ngay mỗi phần nằm ở đâu.

Đây là bước đầu trong chuỗi issue (#26, #27, #30, #31…). Làm trước để các nhánh sau không phải chuyển file thêm một lần nữa.

## Mục tiêu / Không làm / Thất bại nếu

- **Mục tiêu:** chia thư mục như mục "Cấu trúc mới". Mọi lệnh CLI, MCP tool, skill, gói `npm pack` và bộ cài phát hành chạy y như trước.
- **Không làm:** đổi logic, đổi tên hàm hay export, tách `cli.js` hoặc `mcp-server.js` thành file nhỏ hơn (sẽ làm ở bước riêng), sửa các plan/spec cũ trong `docs/superpowers/` (đó là tài liệu lịch sử).
- **Thất bại dù "chạy được" nếu:** một file `.py`, `hooks/*.js`, `native/*` hoặc `skills/*` bị sót đường dẫn và chỉ lỗi khi người dùng chạy thật; hoặc gói phát hành thiếu thư mục.

## Ràng buộc

- Có khoảng 15 chỗ dùng `path.join(__dirname, ...)` để tìm `py/`, `hooks/`, `skills/`, `native/`, `vendor/`, `editor/` và `bin/na-hook-helper.js`. `frida-ctrl.js` đọc nguyên văn `template-match.js` để chèn vào script Frida.
- 35 file test dùng `require("../src/...")`. `package.json` có `main: src/cli.js`. `bin/*.js` require vào `src/`. `.claude-plugin/plugin.json` trỏ `./src/skills/`.
- `README.md`, `docs/project-maintenance.md` và `src/skills/*/SKILL.md` có ghi đường dẫn `src/...`. Chỗ nào trỏ tới file JS bị di chuyển thì phải cập nhật. Đường dẫn `src/py/...` không đổi.
- CI (`.github/workflows/*.yml`) chạy `test/nikke_patch.py` và `test/game-installer.py`. Hai file này thêm `src/py` vào `sys.path`.
- Các script Python import lẫn nhau theo tên module (xem quyết định bên dưới).

## Cách tiếp cận (đã chọn B)

| | Cách | Đánh đổi |
|---|---|---|
| A | Chỉ dựa vào 33 test hiện có | Không tốn công, nhưng không bắt được đường dẫn tài nguyên sai hay gói phát hành thiếu file. Lỗi chỉ lộ ra trên máy người dùng. |
| **B** | **Viết bộ test lưới an toàn trước, rồi mới di chuyển** | **Tốn thêm khoảng nửa ngày. Nhắm đúng vào những gì việc di chuyển có thể làm hỏng. Test đường dẫn tài nguyên và test gói phát hành còn hữu ích lâu dài.** |
| C | Viết unit test hành vi cho từng module | An toàn nhất nhưng tốn gấp nhiều lần. Phần lớn là kiểm tra logic, trong khi lần này logic không đổi. |

Người dùng chọn **B**. Người dùng cũng đồng ý chia theo engine cho game offline, thay vì chia `games/online` và `games/offline`: game offline không có code riêng từng game mà được xử lý theo engine.

## Bộ test lưới an toàn (viết và pass trên code hiện tại trước khi di chuyển)

File mới `test/structure.js`, thêm vào `npm test`:

1. **Bề mặt module:** `test/fixtures/module-surface.json` ghi lại danh sách tên export của từng module (sắp xếp theo thứ tự). Test require từng module theo đường dẫn trong fixture rồi so khớp. Khi di chuyển, chỉ được đổi đường dẫn trong fixture (theo bảng đối chiếu), không được đổi danh sách tên.
2. **Đường dẫn tài nguyên:** quét tĩnh mọi file `.js` trong `src/` và `bin/`, tìm các lời gọi `path.join(__dirname, "<chuỗi cố định>", ...)` và `readLib("...")`, rồi kiểm tra đích tồn tại. Gặp đường dẫn động thì liệt kê rõ trong một danh sách cho phép (allow-list).
3. **Gói phát hành:** `npm pack --dry-run --json` phải chứa đủ các file thiết yếu (danh sách cố định: mọi `.py`, `hooks/*.js`, `native/*.cpp|.inc`, `native/installer/*`, `vendor/minhook/**`, `skills/*/SKILL.md`, `editor/index.html`). Ngoài ra `node bin/na-hook.js --help` thoát với mã 0, và `bin/na-hook-mcp.js` khởi động được (tận dụng `test/mcp-contract.js`).
4. **Không còn đường dẫn cũ:** sau khi di chuyển, không còn file nào trong `src/`, `bin/`, `test/`, `.claude-plugin/`, `.github/`, `package.json`, `README.md`, `docs/project-maintenance.md` hay `src/skills/` nhắc tới vị trí cũ (danh sách lấy từ cột trái của bảng đối chiếu). Phần này được bật sau khi di chuyển xong.

Điều kiện xong: test 1–3 pass trên code cũ và được commit riêng. Sau khi di chuyển, test 1–4 cùng toàn bộ `npm test` và hai test Python trong CI đều pass.

## Cấu trúc mới

```
src/
  cli/          cli.js, autocomplete.js, agent-setup.js
  mcp/          mcp-server.js
  core/         project.js, project-translation.js, project-update.js, project-extractor.js,
                project-skill.js, translation-store.js, translate.js, review.js, routes.js,
                detect.js, inventory.js, profile.js, fonts.js, pe.js, template-match.js
  engines/      unreal.js, locres.js, rpgmaker.js, renpy.js
  games/        index.js                       (từ game-adapters/index.js)
    nikke/      nikke.js, nikke-locale.js
    reverse1999/ reverse1999.js, adapter.js    (adapter.js từ game-adapters/reverse1999.js)
  runtime/      frida-ctrl.js, elevated-ctrl.js, elevated-helper.js, elevated-protocol.js,
                native-gen.js, hooks/, native/, vendor/
  release/      release.js, release-route.js, package-release.js, patch-build.js,
                proxy-template.js, game-installer.js
  translation/  machine-translation.js
  py/           (giữ nguyên: mọi script Python)
  editor/       (giữ nguyên)
  skills/       (giữ nguyên)
```

Thư mục `src/game-adapters/` sẽ bị xoá vì đã rỗng.

### Quyết định của mình (người dùng có thể sửa)

- **Giữ toàn bộ script Python trong `src/py/`.** Lý do: các script import lẫn nhau theo tên module, dựa vào việc chúng nằm chung một thư mục (`game_payload.py` → `nikke_patch.py` → `nikke_nkdb.py`, `extract_story.py` → `nikke_nkdb.py`). Ngoài ra `unity_extract.py` được cả `cli` lẫn `core/fonts.js` dùng, và các test Python (`test/*.py`) thêm `src/py` vào `sys.path`. Tách ra sẽ cần thêm mẹo sửa `sys.path` và dễ hỏng khi chạy thật. Các chỗ `path.join(__dirname, "py", X)` sửa thành `path.join(__dirname, "..", "py", X)`. SKILL.md, CI và test Python giữ nguyên đường dẫn `src/py/...`.
- `fonts.js`, `pe.js`, `template-match.js` vào `core/` vì nhiều nhóm cùng dùng (runtime, release, profile).
- `hooks/` (script Frida theo engine) vào `runtime/` vì chỉ `frida-ctrl.js` dùng tới.
- Tên file giữ nguyên, trừ `game-adapters/reverse1999.js` đổi thành `games/reverse1999/adapter.js` để không trùng tên với logic chính, và `game-adapters/index.js` đổi thành `games/index.js`.
- Không tạo file "cầu nối" (re-export) ở vị trí cũ. Mọi chỗ require được sửa trực tiếp.

## Các bước (người viết plan chi tiết hoá)

1. Viết `test/structure.js` (test 1–3), chạy pass trên code cũ, rồi commit.
2. Di chuyển bằng `git mv` theo bảng trên (giữ lịch sử file), sửa mọi `require` và `__dirname`. Cập nhật `package.json` (`main`), `bin/*.js`, `plugin.json`, `test/*`, `README.md`, `docs/project-maintenance.md`, các `SKILL.md`.
3. Cập nhật fixture bề mặt module theo đường dẫn mới, bật test 4.
4. Chạy `npm test`, `python -B test/nikke_patch.py`, `python -B test/game-installer.py`, rồi commit.

## Để người làm tự quyết

- Cách cụ thể để quét `__dirname` (regex hay parse AST). Regex là đủ nếu có allow-list cho các ca động.
- Gộp bước 2 vào một commit hay chia theo nhóm thư mục. Mỗi commit đều phải pass toàn bộ test.
