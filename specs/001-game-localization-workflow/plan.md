# Implementation Plan: Quy trình Việt hóa game theo project

**Branch**: `main` | **Feature**: `001-game-localization-workflow` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

## Summary

Một project riêng chứa hồ sơ, danh mục, dữ liệu dịch, skill và đầu ra phát hành của một game. CLI và MCP dùng chung nghiệp vụ. Kế hoạch bắt đầu bằng kiểm tra hồi quy về chọn EXE, PE và MCP để hồ sơ có thể dùng làm căn cứ cho các bước dịch, cập nhật DLC và đóng gói.

| Nguồn | Phạm vi hợp nhất | Yêu cầu và mốc |
| --- | --- | --- |
| [Issue #1](https://github.com/ngocanh0202/na-hook/issues/1), [issue #2](https://github.com/ngocanh0202/na-hook/issues/2) | Đường dẫn Windows, EXE/kiến trúc Unreal, dữ liệu PE, tra cứu tiến trình, chẩn đoán mã 740 và 5 | FR-001, FR-002, FR-014, FR-015, FR-017 → mốc 1 |
| [Issue #3](https://github.com/ngocanh0202/na-hook/issues/3) | Hồ sơ Unity IL2CPP, CEF, Lua/tolua và HybridCLR, chọn EXE, PE, tách kết quả MCP và lỗi từ chối runtime | FR-002, FR-014–017 → mốc 1 |
| [Đặc tả mới](spec.md) | Làm việc theo project, dùng lại danh mục, HTML/JavaScript, skill theo game, cập nhật DLC và bộ cài có thể hoàn tác | FR-001–013 → mốc 2–5 |

## Technical Context

**Language/Version** — Node.js CommonJS, giữ ngưỡng Node 16 của package. HTML/JavaScript cho editor cục bộ. C++/Win32 với MSVC cho bộ cài Windows.

**Primary Dependencies** — Dùng `fs`, `path`, `crypto`, `http` của Node và extractor hiện có cho game được hỗ trợ. Giữ Frida cho đường chạy hiện hữu. Bộ đọc PE nội bộ cung cấp dữ liệu cơ bản độc lập với `pe-library` tùy chọn.

**Storage** — Manifest JSON và tệp UTF-8 trong project. Nhật ký cài đặt nằm ở local app data bên ngoài thư mục game. Chi tiết trong [data-model.md](data-model.md).

**Testing** — Bộ kiểm tra `test/*.js` và fixture Windows do dự án sở hữu. Test bao gồm các ca lỗi được mô phỏng, chạy theo phiên MCP mới và kiểm tra cài/gỡ trên thư mục thử.

**Target Platform** — Game Windows x86 và x64 được hỗ trợ. Tool CLI/MCP giữ khả năng phân tích tĩnh trên các môi trường hiện có.

**Project Type** — CLI npm và MCP stdio hiện hữu, editor HTML/JS cục bộ, build và phát hành Windows.

**Performance Goals** — Danh mục hợp lệ qua ba truy vấn có 0 lượt quét đầy đủ. Ca DLC thử giảm ít nhất 30% thời gian khám phá và 30% số byte UTF-8 gửi vào agent, đo trung vị ba lần theo SC-002.

**Constraints** — Project và thư mục cài game tách rời. Các bước khảo sát, trích xuất, dịch và build chỉ đọc game. Thử runtime trong phạm vi được phép. Thay đổi thư mục game chỉ từ nút cài/gỡ sau kiểm tra đích và khả năng tương thích.

**Scale/Scope** — Một project cho một game. Bộ hồi quy ban đầu gồm layout Unreal Win64, Unity IL2CPP, PE32/PE32+ và ứng dụng offline thử cài/gỡ.

## Constitution Check

| Nguyên tắc | Trước nghiên cứu | Sau thiết kế và cách kiểm tra |
| --- | --- | --- |
| I. CLI và MCP | Dùng cả hai giao diện | Dùng chung profile và project. So sánh kết quả từ CLI/MCP ở SC-001 và SC-005. |
| II. Khám phá có giới hạn | Yêu cầu tái sử dụng danh mục | Kiểm tra snapshot qua phiên, phân trang theo byte, refresh giới hạn và đo SC-002. |
| III. Project và skill riêng | Hồ sơ, dữ liệu và skill thuộc project | Dùng kiểm thử tạo skill từ hồ sơ và DLL đã xác minh, rồi mở phiên mới và refresh ca DLC. |
| IV. Dữ liệu dịch dùng chung | Cùng nguồn và quy tắc kiểm tra | Editor và MCP dùng dịch vụ dịch chung. Kiểm tra xung đột revision, placeholder và dữ liệu còn khớp. |
| V. Đóng gói và hoàn tác | Xác minh DLL và đích trước khi ghi | Lặp cài/gỡ, thử xung đột, gián đoạn và so hash thư mục trước cài và sau gỡ. |

Cả hai lần kiểm tra đều đáp ứng hiến chương. Ngoại lệ yêu cầu phê duyệt khi có đề xuất thay đổi nguyên tắc.

## Project Structure

### Documentation (this feature)

```text
specs/001-game-localization-workflow/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── checklists/requirements.md
└── contracts/
    ├── cli-mcp.md
    └── editor-release.md
```

### Source Code (repository root)

```text
src/
├── cli.js, mcp-server.js                # Giao diện hiện có
├── detect.js, pe.js, routes.js          # Nhận diện, PE và gợi ý
├── frida-ctrl.js                        # Chẩn đoán thao tác hiện có
├── profile.js, project.js               # Hồ sơ dùng chung, ngữ cảnh project (mới)
├── inventory.js                        # Scan, truy vấn và phục hồi snapshot
├── translate.js, project-translation.js  # Kiểm tra dữ liệu, cập nhật project (tệp thứ hai mới)
├── editor/                             # Server cục bộ và template HTML/JS (mới)
├── project-skill.js                     # Lưu quy trình đã xác minh (mới)
├── native-gen.js, release.js            # Build hiện có, đóng gói project (tệp thứ hai mới)
└── native/installer/                    # Giao diện và giao dịch cài/gỡ Windows (mới)
test/
├── smoke.js, workflow.js, inventory.js, translate.js, elevated.js, native-cpp.js
└── fixtures/                           # Mẫu PE, bố cục game và ứng dụng thử
```

**Structure Decision** — Giữ package npm và các giao diện hiện có. Bổ sung module theo trách nhiệm ngay trong `src/`. [Nghiên cứu](research.md) ghi các phương án và kết quả xác minh.

## Delivery Sequence

| Mốc | Yêu cầu | Công việc và điều kiện nghiệm thu độc lập |
| --- | --- | --- |
| 1. Windows và MCP | FR-001, FR-002, FR-014, FR-015, FR-016, FR-017 | Kiểm tra các ca hiện có trước. Hoàn thiện đầu vào đường dẫn, chọn EXE, tín hiệu runtime, đọc PE, kết quả profile/MCP có cấu trúc và lỗi runtime. Đạt SC-005 bằng hai fixture và bốn yêu cầu trong cùng phiên. |
| 2. Project và danh mục | FR-001, FR-002, FR-003 | Tách gốc game khỏi project và giữ cách gọi cũ cho project chưa khởi tạo. Kiểm tra cùng tên thư mục, đường dẫn có dấu cách, ghi nguyên tử và chuyển phiên vẫn dùng danh mục hợp lệ. Đạt SC-001. |
| 3. Trích xuất và dịch | FR-004, FR-007, FR-008, FR-009 | Tái sử dụng các extractor, merge theo định danh/nguồn, tạo editor cục bộ, xác thực cập nhật từ cả editor và agent. Chạy lại với dữ liệu cũ, lỗi placeholder và cập nhật trùng. Đạt SC-003. |
| 4. Xác minh proxy và skill, cập nhật DLC | FR-005, FR-006, FR-009, FR-010 | Xác minh đầu ra build mới hoặc DLL có sẵn, ghi skill sau lần trích xuất đã kiểm chứng. Mở phiên mới, cập nhật hai nguồn thử theo phạm vi và đo SC-002. |
| 5. Bộ cài Windows | FR-010, FR-011, FR-012, FR-013 | Đóng gói `.exe` có icon, kiểm tra game/phiên bản và đường dẫn. Chạy cài, gỡ, thử lại sau lỗi có chủ ý, và đối chiếu hash. Đạt SC-004. |

## Complexity Tracking

Một package npm, một project trên đĩa cho mỗi game và một bộ cài offline. Các mốc tách theo đầu ra có thể nghiệm thu để kiểm tra nguyên nhân khi chạy lại.
