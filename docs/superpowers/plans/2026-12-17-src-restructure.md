# Tổ chức lại `src/` (issue #34) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chuyển 38 file JS nằm phẳng trong `src/` vào các thư mục theo vai trò, không đổi logic. Trước khi chuyển phải có bộ test lưới an toàn chứng minh không sót gì.

**Architecture:** Có 3 task. Task 1 viết `test/structure.js` và cho nó pass trên code cũ. Task 2 chuyển file bằng `git mv` theo bảng đối chiếu và sửa mọi `require`/`__dirname`. Task 3 cập nhật tài liệu và mở rộng kiểm tra đường dẫn cũ sang tài liệu.

**Tech Stack:** Node ≥16 (CommonJS), test tự viết theo kiểu `ok(cond, msg)` như `test/smoke.js`, npm, git.

**Spec:** `docs/superpowers/specs/2026-12-17-src-restructure-design.md`

## Global Constraints

- Không đổi logic, tên hàm hay danh sách export của bất kỳ module nào.
- Không tách `cli.js` hay `mcp-server.js`. Không sửa plan/spec cũ trong `docs/superpowers/`.
- `src/py/`, `src/editor/`, `src/skills/` giữ nguyên vị trí. Đường dẫn `src/py/...` trong SKILL.md, CI và `test/*.py` không đổi.
- Không để lại file cầu nối (re-export) ở vị trí cũ.
- Di chuyển bằng `git mv` để giữ lịch sử file.
- Mỗi commit phải pass `npm test`, `python -B test/nikke_patch.py`, `python -B test/game-installer.py`.
- Commit trên nhánh `refactor/34-src-restructure`. Mỗi commit message kết thúc bằng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. `require` lười (17 chỗ `require("./x")` nằm trong thân hàm) chỉ chạy khi gọi lệnh. Nếu đường dẫn sai, test load module sẽ không bắt được. Test quét tĩnh (Task 1, phần 2b) phải resolve được mọi `require` tương đối.
2. `frida-ctrl.js` đọc nguyên văn `template-match.js` bằng `readLib`. Sau khi chuyển, hai file nằm ở hai thư mục khác nhau, nên lệnh `hook` sẽ chết nếu `readLib` không sửa theo. Phần 2a gọi thật `buildInjectScript`/`buildUnityCaptureScript` để chốt điều này.
3. `require("../package.json")` (4 chỗ) và `pkgRoot = path.join(__dirname, "..")` trong `cli.js` sẽ sai tầng khi file vào sâu thêm một cấp. Lệnh `--version` và `mcp-server` sẽ báo lỗi. Phần 2a/2b bắt được, và Task 2 có thêm test `--version` để chốt.
4. Gói `npm pack` thiếu file vì `files` hoặc `.npmignore` (ví dụ `runtime/native/installer/*.cs`, `runtime/vendor/minhook/**`). Phần 3 so sánh toàn bộ file git đang theo dõi với nội dung gói.
5. `plugin.json` và `agent-setup` trỏ `skills/`. Nếu sai, lệnh `skills install` sẽ không cài được skill nào. Phần 2a bắt `SKILLS_DIR`. Task 2 thêm kiểm tra `plugin.json` trỏ tới thư mục có tồn tại.

---

## Bảng đối chiếu (dùng cho Task 2 và 3)

Đường dẫn tính từ `src/`. File không có trong bảng (`py/*`, `editor/*`, `skills/**`) thì không chuyển.

| Cũ | Mới |
|---|---|
| cli.js | cli/cli.js |
| autocomplete.js | cli/autocomplete.js |
| agent-setup.js | cli/agent-setup.js |
| mcp-server.js | mcp/mcp-server.js |
| project.js | core/project.js |
| project-translation.js | core/project-translation.js |
| project-update.js | core/project-update.js |
| project-extractor.js | core/project-extractor.js |
| project-skill.js | core/project-skill.js |
| translation-store.js | core/translation-store.js |
| translate.js | core/translate.js |
| review.js | core/review.js |
| routes.js | core/routes.js |
| detect.js | core/detect.js |
| inventory.js | core/inventory.js |
| profile.js | core/profile.js |
| fonts.js | core/fonts.js |
| pe.js | core/pe.js |
| template-match.js | core/template-match.js |
| unreal.js | engines/unreal.js |
| locres.js | engines/locres.js |
| rpgmaker.js | engines/rpgmaker.js |
| renpy.js | engines/renpy.js |
| game-adapters/index.js | games/index.js |
| game-adapters/reverse1999.js | games/reverse1999/adapter.js |
| reverse1999.js | games/reverse1999/reverse1999.js |
| nikke.js | games/nikke/nikke.js |
| nikke-locale.js | games/nikke/nikke-locale.js |
| frida-ctrl.js | runtime/frida-ctrl.js |
| elevated-ctrl.js | runtime/elevated-ctrl.js |
| elevated-helper.js | runtime/elevated-helper.js |
| elevated-protocol.js | runtime/elevated-protocol.js |
| native-gen.js | runtime/native-gen.js |
| hooks/ | runtime/hooks/ |
| native/ | runtime/native/ |
| vendor/ | runtime/vendor/ |
| release.js | release/release.js |
| release-route.js | release/release-route.js |
| package-release.js | release/package-release.js |
| patch-build.js | release/patch-build.js |
| proxy-template.js | release/proxy-template.js |
| game-installer.js | release/game-installer.js |
| machine-translation.js | translation/machine-translation.js |

### Các chỗ `__dirname` / `package.json` phải sửa sau khi chuyển

| File mới | Hiện tại | Sau khi sửa |
|---|---|---|
| cli/agent-setup.js:13 | `path.join(__dirname, "skills")` | `path.join(__dirname, "..", "skills")` |
| cli/cli.js:331 | `path.join(__dirname,"skills",…)` | `path.join(__dirname,"..","skills",…)` |
| cli/cli.js:499, 508 | `path.join(__dirname,"..")` | `path.join(__dirname,"..","..")` |
| cli/cli.js:935 | `path.join(__dirname,"py",…)` | `path.join(__dirname,"..","py",…)` |
| cli/cli.js:650, 1436 | `require("../package.json")` | `require("../../package.json")` |
| mcp/mcp-server.js:17 | `require("../package.json")` | `require("../../package.json")` |
| core/project-update.js:11 | `require("../package.json")` | `require("../../package.json")` |
| core/fonts.js:142 | `path.join(__dirname, "py", …)` | `path.join(__dirname, "..", "py", …)` |
| core/review.js:13 | `path.join(__dirname, "editor")` | `path.join(__dirname, "..", "editor")` |
| engines/renpy.js:25 | `path.join(__dirname, "py", …)` | `path.join(__dirname, "..", "py", …)` |
| games/nikke/nikke.js:72 | `path.join(__dirname, "py", …)` | `path.join(__dirname, "..", "..", "py", …)` |
| runtime/elevated-ctrl.js:44 | `path.join(__dirname, "..", "bin", …)` | `path.join(__dirname, "..", "..", "bin", …)` |
| runtime/frida-ctrl.js:169 | `readLib(name)` đọc `path.join(__dirname,name)` | đọc `path.join(__dirname,"..","core",name)` |
| release/game-installer.js:17 | `path.join(__dirname, "py", …)` | `path.join(__dirname, "..", "py", …)` |
| release/package-release.js:200, 225 | `path.join(__dirname, "native", "installer", …)` | `path.join(__dirname, "..", "runtime", "native", "installer", …)` |
| translation/machine-translation.js:17 | `path.join(__dirname, "py/argos_vi.py")` | `path.join(__dirname, "..", "py", "argos_vi.py")` |

`runtime/frida-ctrl.js` (`HOOK_DIR`), `runtime/native-gen.js` (`native`, `vendor`) và `editor/server.js` không cần sửa vì thư mục chúng trỏ tới đi cùng file. Số dòng trên là của code hiện tại. Sau khi chuyển, hãy tìm theo nội dung.

---

### Task 1: Bộ test lưới an toàn (pass trên code cũ)

**Files:**
- Create: `test/structure.js`
- Create: `test/fixtures/module-surface.json`
- Modify: `package.json` (thêm `node test/structure.js` vào **đầu** script `test`)

**Interfaces:**
- Produces: `test/fixtures/module-surface.json` có dạng `{ "<đường dẫn từ src/, không có .js>": { "type": "object"|"function"|"array", "keys": ["<tên export, đã sắp xếp>"] } }`. Ví dụ `"cli": {"type":"object","keys":["main", …]}`. Task 2 chỉ đổi khoá của object này.
- Produces: `node test/structure.js --write-surface` sinh lại fixture từ code hiện tại. Chỉ dùng ở Task 1. Task 2 **không** được dùng, vì sinh lại sẽ che mất export bị thiếu.
- Produces: hằng `OLD_PATHS` trong `test/structure.js`, là mảng rỗng ở Task 1. Task 2 điền vào.

Module đưa vào fixture: mọi file `.js` dưới `src/`, trừ `src/hooks/**` (script Frida, không phải module Node), `src/vendor/**` và `src/skills/**`.

- [ ] **Step 1: Viết `test/structure.js` gồm các phần sau, theo kiểu `ok(cond, msg)` của `test/smoke.js`, thoát với mã 1 nếu có FAIL**

  1. **Bề mặt module:** với mỗi khoá `k` trong fixture, `require(path.join(SRC, k))`. Kiểm tra `type` (`Array.isArray` → `"array"`, ngoài ra `typeof`) và `Object.keys(mod).sort()` khớp `keys`. Thêm kiểm tra ngược: mọi file `.js` đủ điều kiện dưới `src/` đều có trong fixture, để file mới không lọt ra ngoài.
  2. **Đường dẫn tĩnh**, quét mọi `.js` dưới `src/` (trừ `hooks/`, `vendor/`) và `bin/`:
     - 2a. Với mỗi `path.join(__dirname, a1, a2, …)`, lấy các đối số đầu tiên là chuỗi literal liên tiếp (dừng ở đối số không phải literal). Ghép với thư mục của file rồi `fs.existsSync`. Riêng `readLib`: test không phân tích tĩnh mà gọi `buildInjectScript({})` và `buildUnityCaptureScript()` của `frida-ctrl`, rồi kiểm tra kết quả chứa chuỗi `function` lấy từ dòng khai báo hàm đầu tiên của `template-match.js`. Nhờ vậy test vẫn đúng dù `readLib` trỏ tới thư mục nào.
     - 2b. Với mỗi `require("./…")` / `require("../…")` (kể cả trong thân hàm) ở `src/`, `bin/` **và** `test/*.js`, gọi `require.resolve` từ thư mục của file đó. Phải resolve được.
  3. **Gói phát hành:**
     - Chạy `npm pack --dry-run --json` (gọi qua `npm.cmd` trên Windows, `shell: true`), lấy `files[].path`.
     - Mọi file trong `git ls-files src bin` phải có trong gói, trừ các file tên `.npmignore`.
     - Mọi giá trị trong `package.json` `bin` và `main` phải trỏ tới file có trong gói.
     - `node bin/na-hook.js --help` và `node bin/na-hook.js --version` thoát mã 0, và `--version` in đúng `package.json` `version`.
  4. **Không còn đường dẫn cũ:** với mỗi `p` trong `OLD_PATHS` (mảng chuỗi dạng `src/xxx.js`, `"./xxx"`…), không file nào trong danh sách quét (`src/**/*.js`, `bin/*.js`, `test/*.js`, `test/*.py`, `package.json`, `.claude-plugin/plugin.json`, `.github/workflows/*.yml`) được chứa nó. Ở Task 1, `OLD_PATHS = []` nên phần này không kiểm tra gì.

- [ ] **Step 2: Sinh fixture và chạy test**

Run: `node test/structure.js --write-surface; node test/structure.js`
Expected: lần 2 in toàn `ok`, dòng cuối không có FAIL, exit 0.

- [ ] **Step 3: Chứng minh test bắt được lỗi (phải làm đủ 3 thử nghiệm, xong thì revert)**

  - Đổi tạm `path.join(__dirname, "py", "renpy_extract.py")` trong `src/renpy.js` thành `"pyx"`. Chạy `node test/structure.js` phải FAIL ở phần 2a.
  - Đổi tạm một `require("./project")` nằm trong thân hàm thành `require("./projectx")`. Phải FAIL ở phần 2b.
  - Xoá tạm một tên khỏi `keys` của `nikke` trong fixture. Phải FAIL ở phần 1.

Sau đó chạy `git checkout -- src test/fixtures` rồi chạy lại `node test/structure.js`. Expected: exit 0.

- [ ] **Step 4: Thêm vào `npm test` và chạy toàn bộ**

Run: `npm test; python -B test/nikke_patch.py; python -B test/game-installer.py`
Expected: tất cả pass.

- [ ] **Step 5: Commit**

```bash
git add test/structure.js test/fixtures/module-surface.json package.json
git commit -m "test: add structure safety net before src restructure (#34)"
```

---

### Task 2: Chuyển file theo bảng đối chiếu

**Files:**
- Move: mọi dòng trong bảng đối chiếu (`git mv`)
- Modify: mọi `require` tương đối trong `src/**`, `bin/*.js`, `test/*.js`; các chỗ trong bảng `__dirname`; `package.json` (`main` → `src/cli/cli.js`); `test/fixtures/module-surface.json` (chỉ đổi khoá); `test/structure.js` (điền `OLD_PATHS`, thêm kiểm tra `plugin.json`)
- `.claude-plugin/plugin.json` giữ `./src/skills/` (không đổi), nhưng có test chốt.

**Interfaces:**
- Consumes: `test/structure.js` và fixture từ Task 1.
- Produces: cấu trúc thư mục mới, dùng cho mọi issue sau.

- [ ] **Step 1: Điền `OLD_PATHS` và thêm kiểm tra `plugin.json`, chạy để thấy FAIL**

Điền `OLD_PATHS` bằng chuỗi `src/<cũ>` của mọi dòng file JS trong bảng đối chiếu (ví dụ `"src/cli.js"`, `"src/game-adapters/"`, `"src/hooks/"`, `"src/native/"`, `"src/vendor/"`). Thêm kiểm tra: mọi đường dẫn trong `plugin.json` bắt đầu bằng `./` đều tồn tại.

Run: `node test/structure.js`
Expected: FAIL ở phần 4 (ví dụ `package.json` vẫn chứa `src/cli.js`).

- [ ] **Step 2: Chuyển file và viết lại `require`**

Dùng một script tạm, đặt ở scratchpad và không commit. Script `git mv` theo bảng, rồi với mỗi `require("./…"|"../…")` trong `src/**`, `bin/*.js`, `test/*.js`:
- resolve target theo **vị trí cũ** của file chứa nó và vị trí cũ của target,
- tra bảng để có vị trí mới,
- ghi lại đường dẫn tương đối mới bằng `path.posix.relative`, có tiền tố `./` khi cần.

Script chỉ đổi đường dẫn bên trong `require("…")` và giữ nguyên phần đuôi `.js` nếu có.

- [ ] **Step 3: Sửa tay các chỗ `__dirname` / `package.json` theo bảng thứ hai, cập nhật `main` trong `package.json`, đổi khoá trong fixture theo bảng đối chiếu (không sinh lại)**

- [ ] **Step 4: Chạy toàn bộ test**

Run: `node test/structure.js; npm test; python -B test/nikke_patch.py; python -B test/game-installer.py`
Expected: tất cả pass, phần 4 không còn FAIL. `git status` cho thấy các file là rename (R), không phải xoá rồi thêm.

- [ ] **Step 5: Kiểm tra bằng tay ba lệnh dùng đường dẫn tài nguyên**

Run: `node -e "const f=require('./src/runtime/frida-ctrl'); const s=f.buildInjectScript({}); const u=f.buildUnityCaptureScript(); const a=require('./src/cli/agent-setup'); console.log(s.length>0, u.length>0, a.bundledSkills().length, require('fs').existsSync(a.SKILLS_DIR))"`
Expected: in `true true <số skill ≥ 6> true`, không lỗi ENOENT. Nếu `bundledSkills` cần đối số, đọc chữ ký của nó trong `agent-setup.js` và truyền đúng.

- [ ] **Step 6: Commit**

```bash
git add -A src bin test package.json
git commit -m "refactor: organize src/ by role (#34)"
```

---

### Task 3: Cập nhật tài liệu

**Files:**
- Modify: `README.md`, `docs/project-maintenance.md`, `src/skills/*/SKILL.md` (chỉ những chỗ trỏ tới file JS đã chuyển; giữ `src/py/...`)
- Modify: `test/structure.js` (thêm `README.md`, `docs/project-maintenance.md`, `src/skills/**/*.md` vào danh sách quét của phần 4)

- [ ] **Step 1: Thêm các file tài liệu vào danh sách quét phần 4, chạy để thấy FAIL**

Run: `node test/structure.js`
Expected: FAIL, liệt kê các dòng `README.md` còn trỏ đường dẫn cũ.

- [ ] **Step 2: Sửa đường dẫn trong tài liệu theo bảng đối chiếu. Nếu README có đoạn mô tả cấu trúc thư mục, thay bằng cây thư mục mới trong spec.**

- [ ] **Step 3: Chạy toàn bộ test**

Run: `npm test; python -B test/nikke_patch.py; python -B test/game-installer.py`
Expected: tất cả pass.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/project-maintenance.md src/skills test/structure.js
git commit -m "docs: update paths after src restructure (#34)"
```
