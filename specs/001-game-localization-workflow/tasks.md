---
description: "Checklist triển khai quy trình Việt hóa game theo project"
---

# Tasks: Quy trình Việt hóa game theo project

**Input** — Tài liệu thiết kế trong `specs/001-game-localization-workflow/`

**Prerequisites** — [Kế hoạch](plan.md), [đặc tả](spec.md), [nghiên cứu](research.md), [mô hình dữ liệu](data-model.md), [CLI/MCP](contracts/cli-mcp.md), [editor và phát hành](contracts/editor-release.md), [hướng dẫn nghiệm thu](quickstart.md)

**Tests** — Bộ hồi quy SC-005 và các ca nghiệm thu SC-001–SC-004 dùng fixture hoặc ứng dụng offline do dự án kiểm soát. Viết ca hồi quy trước khi sửa hành vi. Giữ ca đã xanh để bảo toàn hành vi hiện có.

**Organization** — Bốn user story theo thứ tự US1 (P1), US2 (P2), US3 (P2) và US4 (P3).

## Format: `[ID] [P?] [Story] Description`

- `[P]` đánh dấu việc có thể chạy song song sau khi xong các phụ thuộc được nêu, với tệp chỉnh sửa tách biệt.
- `[USn]` liên kết công việc với user story. Mỗi công việc ghi đường dẫn tệp tính từ gốc repo.

## Path Conventions

- `src/` cho CLI/MCP, mô hình và nghiệp vụ. `src/editor/` cho editor cục bộ. `src/native/installer/` cho bộ cài Windows.
- `test/` cho ca kiểm tra và `test/fixtures/` cho dữ liệu thử. Dữ liệu Việt hóa được tạo trong project của người dùng.

## Phase 1: Setup (Shared Infrastructure)

**Purpose** — Ghi nhận trạng thái checkout và chuẩn bị fixture dùng chung.

- [X] T001 Chạy `node test/smoke.js`, `node test/workflow.js`, `node test/inventory.js` và `node test/translate.js`, đối chiếu với baseline và ghi rõ môi trường có hay thiếu `pe-library` trong `specs/001-game-localization-workflow/research.md`.
- [X] T002 [P] Tạo bộ sinh PE32/PE32+ với tên DLL, symbol và ordinal nhập cùng hàm xuất đã biết, gồm ca import directory lệch đầu section và buffer bị cắt, trong `test/fixtures/pe-images.js`.
- [X] T003 [P] Tạo bộ dựng layout Unreal Shipping và Unity IL2CPP trong `test/fixtures/game-layouts.js`, nhận dữ liệu PE qua đối số và hỗ trợ launcher, uninstaller, crash handler, CEF, dấu hiệu tolua và hai bản nguồn DLC.

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose** — Thống nhất cách định vị project và ghi dữ liệu dùng chung.

- [X] T004 Viết ca kiểm tra manifest mới và cũ, project trùng tên thư mục, gốc lồng nhau qua junction, nguồn cấu hình xung đột, hai writer và lần ghi bị ngắt trong `test/project.js`.
- [X] T005 Triển khai tạo, đọc và xác nhận lại liên kết project với game trong `src/project.js`. Áp dụng `Project Việt hóa.schema_version`, `Project Việt hóa.project_id`, `Project Việt hóa.game_root`, `Project Việt hóa.selected_exe` và `Project Việt hóa.đường dẫn tương đối của các đầu ra`. [Mô hình project](data-model.md#project-việt-hóa)
- [X] T006 Triển khai kiểm tra đường dẫn thật, khóa ghi dùng chung và thay thế JSON nguyên tử trong `src/project.js`. Chạy các ca hai writer và ghi bị ngắt trong `test/project.js`. [Mô hình project](data-model.md#project-việt-hóa) · [Quy tắc cập nhật mục dịch](data-model.md#mục-dịch)

**Checkpoint** — Manifest được đọc hoặc báo lỗi rõ ràng. Dữ liệu đầu ra nằm trong project và chỉ writer hợp lệ mới thay thế được dữ liệu.

## Phase 3: User Story 1 - Khám phá game từ thư mục project (Priority: P1) 🎯 MVP

**Goal** — Chọn đúng game và tệp chạy, trích xuất nguồn hỗ trợ, giữ danh mục qua phiên, xử lý ba issue về Windows và MCP.

**Independent Test** — Dùng project trống và fixture có dấu cách. So hồ sơ CLI/MCP, chạy ba trang hoặc bộ lọc qua phiên mới với cùng `scan_id` và 0 lượt quét lại toàn bộ, trích xuất một nguồn và kiểm tra thư mục game. Chạy các ca Unreal/Unity, PE, bốn phản hồi MCP và lỗi tiến trình mô phỏng. [SC-001 và SC-005](quickstart.md)

### Tests for User Story 1

- [X] T007 [P] [US1] Thêm ca đọc chính xác tên DLL, symbol, ordinal và export, cùng trạng thái bảng PE bị lỗi hoặc không có `pe-library`, trong `test/smoke.js`. Dùng fixture T002.
- [X] T008 [P] [US1] Thêm ca profile CLI/MCP cho đường dẫn có dấu cách hoặc tên chứa `--json`, chọn EXE và phân biệt Unreal x64, Unity IL2CPP, CEF, tolua và HybridCLR trong `test/workflow.js`. Dùng T002–T003 và đối chiếu thư mục game trước và sau ca trích xuất.
- [X] T009 [P] [US1] Thêm ca đọc danh mục hợp lệ từ tiến trình mới, snapshot gắn nhầm project hoặc fingerprint, manifest hỏng và phân trang UTF-8 trong `test/inventory.js`.
- [X] T010 [P] [US1] Viết ca hợp đồng bốn yêu cầu MCP pipelined có một lỗi, batch JSON-RPC của 2025-03-26 và kết quả dài đa byte của 2025-06-18 trong `test/mcp-contract.js`.
- [X] T011 [P] [US1] Thêm ca chẩn đoán Windows bằng mock trong `test/elevated.js` cho PID `5` không tồn tại, tên trùng hoặc khác hoa thường/đuôi `.exe`, lỗi tra cứu, mã 740, mã 5 và runtime từ chối hoặc tiến trình thoát.

### Implementation for User Story 1

- [X] T012 [P] [US1] Hoàn thiện bộ đọc PE có kiểm tra phạm vi và adapter cho caller cũ trong `src/pe.js`, để đọc được cả khi thiếu dependency tùy chọn. Áp dụng `PE.header`, `PE.kiến trúc`, `PE.imports`, `PE.exports` và `PE.trạng thái mỗi bảng`. [Mô hình PE](data-model.md#dữ-liệu-pe-và-chẩn-đoán)
- [X] T013 [P] [US1] Cập nhật xếp hạng EXE, căn cứ engine/backend và gợi ý theo bằng chứng trong `src/detect.js` và `src/routes.js`. Dùng API đọc header hiện có. Áp dụng `Hồ sơ.selected_exe`, `Hồ sơ.exe_candidates`, `Hồ sơ.architecture`, `Hồ sơ.engine`, `Hồ sơ.runtime_signals`, `Dấu hiệu.kind`, `Dấu hiệu.source`, `Dấu hiệu.detail` và `Dấu hiệu.mức bằng chứng`. [Mô hình hồ sơ](data-model.md#hồ-sơ-và-danh-mục)
- [X] T014 [P] [US1] Chuẩn hóa chọn tiến trình và kết quả lỗi trong `src/frida-ctrl.js`, dùng quyền hiện có và kiểm tra bằng mock T011. Áp dụng `Chẩn đoán.operation`, `Chẩn đoán.phase`, `Chẩn đoán.target`, `Chẩn đoán.code`, `Chẩn đoán.os_code`, `Chẩn đoán.message`, `Chẩn đoán.hint` và `Chẩn đoán.evidence`. [Mô hình chẩn đoán](data-model.md#dữ-liệu-pe-và-chẩn-đoán)
- [X] T015 [P] [US1] Đọc và xác thực snapshot đã lưu trong `src/inventory.js` với fingerprint nhận qua đối số, giữ API phân trang và xuất trạng thái hoặc lỗi có lý do. Áp dụng `Danh mục.liên kết project`, `Danh mục.fingerprint`, `Danh mục.scan_id`, `Danh mục.đường dẫn tương đối`, `Danh mục.loại`, `Danh mục.kích cỡ`, `Danh mục.mtime`, `Danh mục.thông tin nguồn cần xác minh`, `Danh mục.trạng thái đọc` và `Danh mục.refresh_reason`. [Mô hình danh mục](data-model.md#hồ-sơ-và-danh-mục)
- [X] T016 [US1] Tạo hàm dựng và lưu hồ sơ dùng chung từ T012–T013 trong `src/profile.js`. Áp dụng `Hồ sơ.schema_version`, `Hồ sơ.project_id`, `Hồ sơ.fingerprint`, `Hồ sơ.generated_at` và `Hồ sơ.warnings`. Dùng fingerprint cho việc đọc snapshot ở T015. [Mô hình hồ sơ](data-model.md#hồ-sơ-và-danh-mục)
- [X] T017 [US1] Nối `project init`, `project status`, `profile`, `inventory` và `/pe` trong `src/cli.js` với phần project, PE và danh mục. Tách đối số đường dẫn khỏi cờ, in hai vị trí trước khi khám phá và giữ `na-hook run <dir>` tương thích. [Hợp đồng CLI/MCP](contracts/cli-mcp.md)
- [X] T018 [US1] Nối `project_status`, `game_profile`, `game_inventory`, `pe_info` và thông tin lỗi hiện có trong `src/mcp-server.js`. Tách phản hồi theo ID, giới hạn byte trước serialize, xử lý batch theo phiên bản và giữ `content` cho client cũ. [Hợp đồng CLI/MCP](contracts/cli-mcp.md)
- [X] T019 [US1] Nối `extract` và `project_extract` vào extractor đã hỗ trợ trong `src/cli.js` và `src/mcp-server.js`, kiểm tra đường dẫn nguồn và lưu chuỗi cùng metadata vào project. Chạy ca chỉ đọc gốc game trong `test/workflow.js`. [Hợp đồng trích xuất](contracts/cli-mcp.md)
- [X] T020 [US1] Đóng gói skill khám phá chung tại `src/skills/game-discovery/SKILL.md` và công bố đường dẫn qua `project status` trong `src/cli.js` và `src/mcp-server.js`. Hướng dẫn cài đặt, chọn project/game, thiết lập CLI/MCP, phân trang và trích xuất trong `README.md`.
- [X] T021 [US1] Chạy ca SC-001 và SC-005 trong `specs/001-game-localization-workflow/quickstart.md` cùng các bộ `test/smoke.js`, `test/workflow.js`, `test/inventory.js`, `test/mcp-contract.js` và `test/elevated.js`.

**Checkpoint** — CLI và agent khám phá và trích xuất được từ cùng project. Cả hai chọn cùng EXE và dùng lại danh mục hợp lệ qua phiên mới.

## Phase 4: User Story 2 - Dịch thủ công hoặc bằng AI trên cùng dữ liệu (Priority: P2)

**Goal** — Editor HTML/JS và agent đọc, sửa và kiểm tra cùng một bản dịch.

**Independent Test** — Dùng dữ liệu đã trích xuất. Lưu một dòng tiếng Việt trong editor và một dòng khác qua MCP. Mở lại cả hai, thử mất placeholder hoặc ghi bằng revision cũ và kiểm tra mục hợp lệ đã lưu. [SC-003](quickstart.md)

### Tests for User Story 2

- [X] T022 [P] [US2] Viết ca bảo toàn dữ liệu cũ, ghi xen kẽ editor/MCP, từ chối ID lạ, placeholder hoặc thẻ lỗi và xung đột revision trong `test/project-translation.js`.
- [X] T023 [P] [US2] Viết ca hợp đồng GET/PATCH phân trang, lỗi từng mục và bảo vệ thao tác ghi loopback trong `test/project-editor.js`. [Hợp đồng editor](contracts/editor-release.md)

### Implementation for User Story 2

- [X] T024 [P] [US2] Tạo nghiệp vụ đọc, merge, kiểm tra và ghi dùng chung trong `src/project-translation.js` và tái sử dụng validator trong `src/translate.js`. Áp dụng `Mục dịch.metadata`, `Mục dịch.glossary`, `Mục dịch.key`, `Mục dịch.value`, `Mục dịch.tags`, `Mục dịch.source_fn`, `Mục dịch.id`, `Mục dịch.source_ref`, `Mục dịch.source_text_hash`, `Mục dịch.status` và `Mục dịch.revision`. [Mô hình mục dịch](data-model.md#mục-dịch)
- [X] T025 [P] [US2] Tạo template hiển thị nguyên văn, bản dịch, phân trang, trạng thái lưu và lỗi theo mục trong `src/editor/index.html` và `src/editor/editor.js`. Dùng hợp đồng GET/PATCH với dữ liệu thử cho tới khi T026 hoàn tất. [Hợp đồng editor](contracts/editor-release.md)
- [X] T026 [US2] Phục vụ template và nối GET/PATCH vào dịch vụ T024 trong `src/editor/server.js` sau T025. Giới hạn project và loopback, kiểm tra origin/token khi ghi và trả kết quả áp dụng hoặc từ chối theo mục. [Hợp đồng editor](contracts/editor-release.md)
- [X] T027 [US2] Nối tạo template sau trích xuất, `translate edit`, phân trang và ghi ID/revision vào `src/cli.js` và `src/mcp-server.js`, giữ `key` và `index` cho caller cũ. Trả vị trí editor và revision qua `project_extract`. [Hợp đồng editor](contracts/editor-release.md)
- [X] T028 [US2] Chạy ca SC-003 và xác nhận editor mở lại dữ liệu vừa ghi bằng `test/project-translation.js`, `test/project-editor.js` và `specs/001-game-localization-workflow/quickstart.md`.

**Checkpoint** — Người dịch và agent có thể tiếp tục phần việc của nhau trên cùng dữ liệu.

## Phase 5: User Story 3 - Lưu skill theo game và xử lý bản cập nhật (Priority: P2)

**Goal** — Lưu quy trình đã xác minh, mở lại bao quát phần DLC thay đổi và giữ bản dịch còn khớp.

**Independent Test** — Dùng project đã trích xuất và DLL thử tương thích. Tạo skill, mở phiên agent mới, refresh hai nguồn DLC và kiểm tra các bản dịch. Đo trung vị ba lần so với khảo sát từ đầu. [SC-002](quickstart.md)

### Tests for User Story 3

- [X] T029 [P] [US3] Viết ca xuất và đọc lại skill khi đã có trích xuất và DLL xác minh, đầu vào thiếu bằng chứng và nhận diện game không khớp trong `test/project-skill.js`.
- [X] T030 [P] [US3] Viết ca refresh nguồn mới và nguồn đổi, giữ snapshot trước khi refresh lỗi, giữ bản dịch và đánh dấu nguyên văn thay đổi trong `test/project-refresh.js`.
- [X] T031 [P] [US3] Chuẩn bị chương trình thử và adapter tương thích trong `test/fixtures/offline-localization-app.cs` và `test/fixtures/offline-localization-adapter.cs`. Viết ca DLL tự build hoặc có sẵn, sai fingerprint/hash/kiến trúc và thiếu kết quả chạy thử trong `test/proxy-compatibility.js`.

### Implementation for User Story 3

- [X] T032 [P] [US3] Nối build DLL theo recipe đã biết của ứng dụng offline thử vào hạ tầng MSVC trong `src/native-gen.js` sau T031. Ghi đầu ra và bằng chứng build trong project. [Hợp đồng build](contracts/editor-release.md#xuất-skill-và-bản-phát-hành)
- [X] T033 [P] [US3] Triển khai tạo và đọc báo cáo tương thích từ DLL và bằng chứng có sẵn trong `src/release.js` sau T031. Áp dụng `Hồ sơ proxy.đường dẫn project`, `Hồ sơ proxy.origin`, `Hồ sơ proxy.kiến trúc`, `Hồ sơ proxy.runtime`, `Hồ sơ proxy.fingerprint phiên bản game`, `Hồ sơ proxy.SHA-256` và `Hồ sơ proxy.kết quả chạy thử`. [Mô hình tương thích](data-model.md#skill-và-bằng-chứng-tương-thích)
- [X] T034 [P] [US3] Triển khai refresh theo phạm vi và quay lại quét toàn bộ có lý do khi cần trong `src/inventory.js` sau T030. Giữ snapshot đã xác nhận khi quá trình thất bại. Áp dụng `Danh mục.fingerprint`, `Danh mục.trạng thái đọc` và `Danh mục.refresh_reason`. [Mô hình danh mục](data-model.md#hồ-sơ-và-danh-mục)
- [X] T035 [US3] Tạo trình xuất skill trong `src/project-skill.js` sau T029 và T033. Áp dụng `Skill.ID game`, `Skill.phiên đã thử`, `Skill.đường dẫn tương đối tới hồ sơ và nguồn`, `Skill.những bước đã kiểm chứng`, `Skill.cách xác minh`, `Skill.nhánh xử lý DLC`, `Skill.phiên bản tương thích` và `Skill.kết quả trích xuất`. [Mô hình skill](data-model.md#skill-và-bằng-chứng-tương-thích)
- [X] T036 [US3] Nối `proxy build`, `proxy verify`, `skill export` và `project refresh` trong `src/cli.js`, cùng `project_refresh` trong `src/mcp-server.js`, sau T032–T035. Dùng merge T024 khi trích xuất lại nguồn, theo `Mục dịch.id`, `Mục dịch.source_text_hash` và `Mục dịch.status`. [Mô hình mục dịch](data-model.md#mục-dịch)
- [X] T037 [US3] Chạy `test/project-skill.js`, `test/project-refresh.js` và `test/proxy-compatibility.js`, rồi đo thời gian và byte UTF-8 theo SC-002 trong `specs/001-game-localization-workflow/quickstart.md`.

**Checkpoint** — Phiên mới dùng skill và danh mục đã có, giữ bản dịch còn khớp và đạt ngưỡng của ca DLC đại diện.

## Phase 6: User Story 4 - Phát hành, cài và gỡ bản Việt hóa (Priority: P3)

**Goal** — Tạo một `.exe` có icon game, kiểm tra đúng đích, cài được bản dịch và gỡ an toàn theo nhật ký.

**Independent Test** — Đóng gói lần lượt DLL build mới và DLL có sẵn. Cài vào fixture đúng phiên bản, xác nhận chuỗi dịch rồi gỡ và so SHA-256. Chạy thêm đích sai, tệp trùng, DLL sai và ca gián đoạn. [SC-004](quickstart.md)

### Tests for User Story 4

- [X] T038 [P] [US4] Viết ca hợp đồng tạo gói từ DLL build hoặc có sẵn, từ chối DLL lệch fingerprint và dữ liệu dịch lỗi trong `test/release.js`, rồi thêm ca kiểm tra icon và manifest tài nguyên trong `test/native-cpp.js`. Dùng báo cáo tương thích từ T033.
- [X] T039 [P] [US4] Dùng chương trình offline từ T031 để viết ca cài/gỡ, xung đột tệp có sẵn, đích sai, tệp đã sửa và lỗi giữa chừng trong `test/installer.js`.

### Implementation for User Story 4

- [X] T040 [P] [US4] Tạo manifest và kiểm tra toàn bộ dữ liệu phát hành trong `src/package-release.js` sau T038. Áp dụng `Bản phát hành.release_id`, `Bản phát hành.fingerprint game`, `Bản phát hành.metadata DLL` và `Bản phát hành.danh sách tệp đích tương đối với hash SHA-256`. [Mô hình phát hành](data-model.md#bản-phát-hành-và-nhật-ký-cài-đặt)
- [X] T041 [P] [US4] Triển khai kiểm tra đích và giao dịch cài/gỡ trong `src/native/installer/InstallTransaction.cs` sau T039. Áp dụng `Nhật ký cài đặt.installation_id`, `Nhật ký cài đặt.khóa theo gốc game đã chuẩn hóa`, `Nhật ký cài đặt.đường dẫn`, `Nhật ký cài đặt.hash dự kiến`, `Nhật ký cài đặt.trạng thái trước và sau thao tác` và `Nhật ký cài đặt.vòng đời`. [Mô hình nhật ký](data-model.md#bản-phát-hành-và-nhật-ký-cài-đặt)
- [X] T042 [US4] Tạo cửa sổ Win32, icon, ô chọn thư mục và nút cài/gỡ gọi T041 trong `src/native/installer/InstallerForm.cs`. Hiển thị kết quả và tình trạng cần khôi phục. [Hợp đồng giao diện](contracts/editor-release.md#giao-diện-người-chơi)
- [X] T043 [US4] Nối `package --proxy` trong `src/cli.js` và bước build tài nguyên thành một `.exe` trong `src/package-release.js` sau T040–T042. Kiểm tra icon và manifest tài nguyên bằng `test/packaged-release.js`.
- [X] T044 [US4] Chạy `test/release.js`, `test/installer.js`, `test/native-cpp.js` và ca SC-004 trong `specs/001-game-localization-workflow/quickstart.md` sau T043. Kiểm tra thao tác lặp và danh sách/hash tệp game sau gỡ.

**Checkpoint** — Bản dịch hiện trong ứng dụng thử, bộ cài gỡ đúng tệp thuộc bản Việt hóa và giữ tệp có sẵn.

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose** — Cập nhật tài liệu sử dụng và xác minh toàn bộ luồng.

- [X] T045 [P] Bổ sung vào `README.md` cách nạp skill theo game, mở editor, xử lý DLC, đóng gói và gỡ sau phần CLI/MCP của T020.
- [X] T046 [P] Nối các bộ hồi quy mới vào `package.json`, giữ lệnh Node hiện có và ghi cách chạy riêng ca Windows cần MSVC trong `specs/001-game-localization-workflow/quickstart.md`.
- [X] T047 Chạy `npm test` theo `package.json`, xác minh SC-001–SC-005 theo `specs/001-game-localization-workflow/quickstart.md` và đối chiếu các bất biến của `.specify/memory/constitution.md`.

## Dependencies & Execution Order

### Phase Dependencies

`Setup T001–T003 → Foundational T004–T006 → US1 T007–T021 → US2 T022–T028 → US3 T029–T037 → US4 T038–T044 → Polish T045–T047`

### User Story Dependencies

| Story | Yêu cầu | Điều kiện tích hợp | Đầu vào để nghiệm thu riêng |
| --- | --- | --- | --- |
| US1 | FR-001, FR-002, FR-003, FR-004, FR-005, FR-014, FR-015, FR-016, FR-017 | T004–T006 | Project trống và fixture PE/layout của T002–T003. |
| US2 | FR-007, FR-008, FR-009 | Đầu ra trích xuất của US1 | Dữ liệu dịch có sẵn, gồm tiếng Việt và placeholder. |
| US3 | FR-005, FR-006, FR-009, FR-010 | Hồ sơ/danh mục US1 và thao tác merge US2 | Project mẫu đã trích xuất, DLL thử có báo cáo và hai nguồn DLC. Có thể chạy qua CLI và MCP. |
| US4 | FR-010, FR-011, FR-012, FR-013 | Dữ liệu dịch US2 và báo cáo tương thích của T033 | Fixture Windows, dữ liệu dịch đã kiểm tra và báo cáo tương thích. Có thể nghiệm thu bằng fixture đã chuẩn bị. |

### Within Each User Story

- Chạy test trước khi sửa. Với ca đã qua tại baseline, giữ nó làm hồi quy.
- Chốt mô hình và nghiệp vụ trước khi nối CLI, MCP, editor hoặc bộ cài.
- Chạy checkpoint mỗi story trước khi chuyển mốc. Các bước sửa chung `src/cli.js` hoặc `src/mcp-server.js` đi tuần tự.

### Parallel Opportunities

- Setup: T002 và T003 cùng dựng fixture từ các đầu vào đã xác định.
- US1: T007–T011 có tệp kiểm tra riêng. Sau đó T012–T015 có thể triển khai độc lập.
- US2: T022 và T023 viết test song song. T024 và T025 làm phần dữ liệu và UI từ cùng hợp đồng.
- US3: T029–T031 có tệp kiểm tra riêng. T032–T034 lần lượt phụ thuộc T031, T031 và T030.
- US4: T038 và T039 viết test riêng. T040 tạo gói và T041 thực hiện giao dịch sau khi test tương ứng đã có.
- Polish: T045 và T046 có thể chạy song song sau T044. T047 chạy sau cả hai.

## Parallel Example: User Story 1

T012 sửa parser trong `src/pe.js` đồng thời T013 cập nhật nhận diện trong `src/detect.js` và `src/routes.js`. T013 gọi API đọc header hiện có. T016 ghép kết quả sau khi cả hai hoàn tất.

## Parallel Example: User Story 2

T024 sửa dịch vụ lưu và xác thực trong `src/project-translation.js`. T025 dựng giao diện trong `src/editor/index.html` và `src/editor/editor.js` bằng phản hồi GET/PATCH mẫu. T026 nối hai phần.

## Parallel Example: User Story 3

T032 hoàn thiện đường build DLL thử trong `src/native-gen.js`. T034 xử lý snapshot DLC trong `src/inventory.js`. T036 nối lệnh sau khi các phần đã kiểm tra.

## Parallel Example: User Story 4

T040 tạo manifest trong `src/package-release.js`. T041 dùng fixture manifest để kiểm tra giao dịch cài/gỡ trong `src/native/installer/InstallTransaction.cs`. T043 tích hợp đầu ra sau T042.

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Chạy T001–T006 và xác nhận môi trường baseline.
2. Ưu tiên bộ hồi quy ba issue, rồi hoàn thành gắn project, truy vấn qua phiên và trích xuất một nguồn hỗ trợ.
3. Dừng ở checkpoint T021 để trình diễn CLI và MCP trên fixture và đối chiếu SC-001/SC-005.

### Incremental Delivery

1. Thêm editor và thao tác agent trên cùng dữ liệu sau MVP, xác minh SC-003.
2. Thêm xác minh DLL, skill theo game và refresh DLC, đo SC-002.
3. Thêm bộ cài cài/gỡ và kiểm tra cả hai đường build/reuse theo SC-004.
4. Rà tài liệu và chạy toàn bộ ca nghiệm thu.

### Parallel Team Strategy

Phân công theo nhóm `[P]` trong từng mốc. Một người tích hợp các thay đổi chạm cùng tệp CLI/MCP theo thứ tự phụ thuộc.

## Notes

- Hợp đồng dự kiến trong `contracts/` và mô hình trong `data-model.md` là căn cứ khi làm từng task.
- Các bước khám phá, trích xuất, chỉnh dịch và build chỉ đọc thư mục game. Các ca Windows động dùng fixture offline hoặc mock.
