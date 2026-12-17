# Editor skill rule + per-game skills (issue #31) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent mở trang sửa bản dịch một cách nhất quán. `na-hook translate edit --project <dir>` dùng được khi tự chạy. NIKKE và Reverse:1999 có skill riêng.

**Architecture:** Task 1 sửa CLI (`--project`, lỗi dễ hiểu, dòng Ctrl+C). Task 2 tách hai skill riêng từng game ra khỏi skill chung, chuyển nguyên văn. Task 3 thêm quy tắc mở editor và từ khoá tiếng Việt vào skill chung, rồi cập nhật README.

**Tech Stack:** Node ≥16 CommonJS, `node:test` + `node:assert/strict` (như `test/agent-setup.js`), Markdown SKILL.md.

**Spec:** `docs/superpowers/specs/2026-12-17-skills-editor-per-game-design.md`

## Global Constraints

- Không đổi giao diện hay API của editor (`src/editor/*`). Không làm phần #26, #30, #33.
- Nội dung NIKKE và Reverse:1999 chuyển **nguyên văn**. Chỉ được đổi tiêu đề mục và câu nối.
- Skill mới đặt ở `src/skills/game-nikke/SKILL.md` và `src/skills/game-reverse1999/SKILL.md`. Frontmatter có `name` trùng tên thư mục và `description` dài ít nhất 40 ký tự (test hiện có bắt buộc).
- Viết skill theo `superpowers:writing-skills` (mô tả bắt đầu bằng "Use when…", ghi điều kiện kích hoạt).
- Commit trên nhánh `feat/31-skills-editor`. Commit message kết thúc bằng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Mỗi commit phải pass `npm test`.

## Review Focus

1. Chạy `translate edit` ngoài project mà **không** có `--project` vẫn phải báo lỗi dễ hiểu, thoát mã 1, không in stack trace (trước đây in stack trace).
2. `--project` trỏ vào thư mục không tồn tại hoặc không phải project thì báo lỗi dễ hiểu, không in stack trace.
3. Khi có cả `NA_HOOK_WORKDIR` lẫn `--project`, `--project` thắng. Người dùng gõ tay thì ý họ rõ hơn biến môi trường còn sót lại.
4. Sau khi tách skill, nội dung không được rơi rớt: mọi dòng có chữ NIKKE/Reverse trong ba skill chung lúc trước phải xuất hiện ở skill riêng, trừ dòng trỏ tới mới thêm.
5. `skills install` và plugin Claude cài được cả skill mới. Test hiện có đã chạy `skills install` và kiểm tra mọi `bundledSkills()`.

---

### Task 1: `na-hook translate edit --project <dir>`

**Files:**
- Modify: `src/cli/cli.js`: nhánh `argv[0]==="translate" && argv[1]==="edit"` (khoảng dòng 1468) và dòng help `translate edit` (khoảng dòng 19 của `--help`)
- Test: `test/project-editor.js` (thêm cuối file, theo kiểu assert hiện có)

**Interfaces:**
- Produces: CLI `na-hook translate edit [--project <project_dir>]`. Đầu ra stdout dòng 1 là URL `http://127.0.0.1:<port>/`, dòng 2 là `Ctrl+C để dừng trình sửa.` Lỗi in một dòng ra stderr, thoát mã 1.

Cách phân giải project: có `--project` thì `projectFiles.resolveProject({ workdir: path.resolve(dir) })`, còn không thì `new App().project` như hiện tại. `--project` nhận **thư mục project**, giống `NA_HOOK_WORKDIR`, vì code hiện tại không có cách tìm project từ thư mục game.

Thông báo lỗi khi không có project, giữ nguyên văn:
`Không tìm thấy project na-hook. Dùng: na-hook translate edit --project <thư mục project>  (tạo mới: na-hook project init --game <thư mục game>)`

- [ ] **Step 1: Viết test**

Trong `test/project-editor.js`, dùng `spawn` (không dùng `spawnSync`, vì server chạy mãi) cho `node bin/na-hook.js translate edit --project <dir>` với một project tạo bằng `initProject` trong thư mục tạm:
  - đọc stdout tới khi có dòng khớp `/^http:\/\/127\.0\.0\.1:\d+\/$/m`, rồi gửi `GET /` tới URL đó và assert `status === 200`;
  - assert stdout có `Ctrl+C`;
  - kill tiến trình con.

Thêm hai ca bằng `spawnSync`:
  - chạy `translate edit` với `cwd` là một thư mục tạm rỗng và `env` không có `NA_HOOK_WORKDIR`: assert `status === 1`, stderr khớp `/Không tìm thấy project/` và **không** khớp `/\n\s+at /`;
  - chạy `translate edit --project <thư mục tạm không phải project>`: assert y như trên.

- [ ] **Step 2: Chạy test, thấy fail**

Run: `node test/project-editor.js`
Expected: FAIL. Ca `--project` không in URL (cờ bị bỏ qua, lỗi project required), và ca lỗi có stack trace.

- [ ] **Step 3: Sửa nhánh `translate edit` trong `cli.js`**

Đọc `--project` bằng `commandOptions(argv.slice(2), { values: ["project"] })`, là helper đã có trong file. Bọc phần phân giải project trong `try`, lỗi thì `console.error(<thông báo trên>)` và `return 1`. Sau URL in `Ctrl+C để dừng trình sửa.` Cập nhật dòng help thành `translate edit [--project <dir>]`.

- [ ] **Step 4: Chạy test, thấy pass, rồi chạy toàn bộ**

Run: `node test/project-editor.js; npm test`
Expected: tất cả pass.

- [ ] **Step 5: Commit**

```bash
git add src/cli/cli.js test/project-editor.js
git commit -m "feat: translate edit --project with a friendly error (#31)"
```

---

### Task 2: Skill riêng `game-nikke` và `game-reverse1999`

**Files:**
- Create: `src/skills/game-nikke/SKILL.md`, `src/skills/game-reverse1999/SKILL.md`
- Modify: `src/skills/game-text-extraction/SKILL.md` (bỏ mục `## GODDESS OF VICTORY: NIKKE (PC)`, `## Reverse:1999 (PC Global)`, `### Order and group Reverse:1999 translations` và đoạn Reverse:1999 trong "Reading the result")
- Modify: `src/skills/game-translation-review-release/SKILL.md` (bỏ `## NIKKE PC local tests` và `### Reverse:1999 PC Global`)
- Modify: `src/skills/game-translation-workflow/SKILL.md` (bỏ đoạn NIKKE ở đầu và gạch đầu dòng Reverse:1999 ở bước 4)
- Test: `test/agent-setup.js`

**Interfaces:**
- Produces: tên skill `game-nikke`, `game-reverse1999`. Task 3 dùng hai tên này trong mục "Game-specific skills".

Cấu trúc mỗi skill riêng: frontmatter, rồi các mục `## Nhận diện` (exe và thư mục), `## Trích xuất`, `## Dịch` (chỉ khi có nội dung chuyển sang), `## Thử và phát hành`. Mục `## Sửa bản dịch` có đúng một dòng: dùng `translation_editor`, dự phòng `na-hook translate edit --project <project>`.

Description, giữ nguyên văn:
- game-nikke: `Use when the game is GODDESS OF VICTORY: NIKKE on PC (nikke.exe, nikke_Data) and you extract, translate, apply or restore its locale tables with na-hook (na-hook nikke extract/import/check/apply/restore).`
- game-reverse1999: `Use when the game is Reverse:1999 PC Global (reverse1999.exe, reverse1999_Data) and you extract its language tables, order UI and story translations, or test and release them through the version.dll proxy and TSV route with na-hook.`

- [ ] **Step 1: Viết test trong `test/agent-setup.js`**

  - Thêm `"game-nikke"` và `"game-reverse1999"` vào danh sách tên trong test `skills install copies every bundled skill`.
  - Thêm test mới `game-specific content lives in per-game skills`:
    - với mỗi skill chung `game-text-extraction`, `game-translation-review-release`, `game-translation-workflow`: assert không có dòng tiêu đề (`/^#+ .*(NIKKE|Reverse:1999)/m`), và có nhắc `game-nikke` hoặc `game-reverse1999`;
    - `game-nikke/SKILL.md` chứa `na-hook nikke apply` và `nikke restore`;
    - `game-reverse1999/SKILL.md` chứa `json_language_en` và `EN_Language.json`.

- [ ] **Step 2: Chạy test, thấy fail**

Run: `node test/agent-setup.js`
Expected: FAIL vì thiếu `game-nikke` trong `bundledSkills()`.

- [ ] **Step 3: Chụp lại mọi dòng game-specific để đối chiếu**

Run: `grep -hiE "nikke|reverse" src/skills/game-text-extraction/SKILL.md src/skills/game-translation-review-release/SKILL.md src/skills/game-translation-workflow/SKILL.md > <scratch>/before.txt`

- [ ] **Step 4: Tạo hai skill, chuyển nguyên văn, để lại dòng trỏ tới**

Dòng trỏ tới trong skill chung: `- NIKKE PC → load skill **game-nikke**.` / `- Reverse:1999 PC Global → load skill **game-reverse1999**.`

- [ ] **Step 5: Đối chiếu không rơi rớt nội dung**

Với mỗi dòng trong `before.txt`, trừ dòng tiêu đề, kiểm tra nó có mặt nguyên văn trong `game-nikke/SKILL.md` hoặc `game-reverse1999/SKILL.md`. Dùng một lệnh node một dòng, in các dòng bị thiếu.
Expected: không dòng nào thiếu.

- [ ] **Step 6: Chạy test**

Run: `node test/agent-setup.js; npm test`
Expected: tất cả pass.

- [ ] **Step 7: Commit**

```bash
git add src/skills test/agent-setup.js
git commit -m "feat: split NIKKE and Reverse:1999 into per-game skills (#31)"
```

---

### Task 3: Quy tắc mở editor + từ khoá tiếng Việt

**Files:**
- Modify: `src/skills/game-translation-workflow/SKILL.md`: mục mới `## See or edit translations at any time` ngay sau `## The one rule…`, mục mới `## Game-specific skills` trước `## Steps`
- Modify: `src/skills/game-translation-review-release/SKILL.md`: description, và dòng `translation_editor` trong mục Review
- Modify: `README.md`: dòng `na-hook translate edit` (khoảng dòng 491 và 503) thêm `--project <dir>`; bảng skill (khoảng dòng 168-173) thêm hai skill riêng
- Test: `test/agent-setup.js`

Nội dung mục "See or edit translations at any time" phải có đủ 4 ý:
1. Khi người dùng muốn xem, sửa, duyệt hoặc mở trang review bản dịch, ở bất kỳ bước nào, kể cả giữa vòng dịch, thì gọi `translation_editor` ngay và đưa URL.
2. Báo rằng trang tắt khi agent hoặc phiên khởi động lại, và đưa lệnh tự mở `na-hook translate edit --project <project_dir>` với đường dẫn project thật.
3. Tạm dừng `translation_apply` cho tới khi người dùng bảo tiếp. Khi tiếp tục, đọc lại batch từ offset 0 để lấy revision mới.
4. Không bao giờ tự duyệt thay người dùng.

Description mới của `game-translation-review-release`, giữ nguyên văn:
`Use when a na-hook game translation needs human review or editing (translation editor, "sửa bản dịch", "xem bản dịch", "duyệt", "mở trang review/editor", review HTML file, CSV/PO for translators, translation_import) or a release for players (patch_build, proxy DLL, release_package installer).`

- [ ] **Step 1: Viết test trong `test/agent-setup.js`**

Thêm test `the entry skill opens the editor on request and points at per-game skills`:
  - `game-translation-workflow` khớp `/## See or edit translations at any time/`, có `translation_editor`, `translate edit --project`, `game-nikke`, `game-reverse1999`;
  - mục đó đứng **trước** `## Steps` (so sánh `indexOf`);
  - description của `game-translation-review-release` chứa `sửa bản dịch`.

- [ ] **Step 2: Chạy test, thấy fail**

Run: `node test/agent-setup.js`
Expected: FAIL ở test mới.

- [ ] **Step 3: Sửa hai skill và README theo nội dung trên**

- [ ] **Step 4: Chạy test**

Run: `npm test`
Expected: tất cả pass.

- [ ] **Step 5: Commit**

```bash
git add src/skills README.md test/agent-setup.js
git commit -m "feat: entry skill opens the editor on request (#31)"
```
