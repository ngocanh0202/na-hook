# Live Translation Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cho phép tìm và sửa câu đang chơi từ OCR cục bộ hoặc từ phiên Frida offline đã xác minh.

**Architecture:** Editor localhost nhận câu vào lịch sử riêng của tab. Server tìm trong dữ liệu project và chỉ nạp lại sau khi lưu thành công từ tab bật Hook.

**Tech Stack:** Node.js, JavaScript trình duyệt, Canvas, Tesseract.js, Frida controller hiện có.

**Spec:** [Thiết kế #29](../specs/2026-12-18-live-translation-editor-design.md)

## Global Constraints

Không mở game online để thử. Không thêm attach tự động. Giữ editor mở từ file hoạt động như cũ. Mỗi mục chạy test mới trước khi viết code, xác nhận lỗi đúng nguyên nhân rồi chạy lại đến khi xanh. Commit riêng các file liên quan từng mục.

## 1. Tìm và chọn câu

- [ ] Tạo test/live-search.js với project nhiều parts, hai dòng cùng bản dịch khác ID, tiếng Việt dạng tổ hợp, khoảng trắng và câu con xuất hiện trước câu khớp toàn bộ. Chạy node test/live-search.js.
- [ ] Thêm tìm kiếm riêng trong src/core/project-translation.js qua bộ đọc project hiện tại. Chuẩn hóa NFC, khoảng trắng và chữ thường ở cả key và value. Xếp khớp nguyên câu trước khi phân trang, giữ ID, ngữ cảnh, revision và giá trị gốc. Truy vấn trống trả danh sách rỗng.
- [ ] Thêm GET /live/search?q= trong src/editor/server.js. Kiểm thử qua test/project-editor.js và chạy node test/project-translation.js để giữ hành vi tìm thường.

## 2. Giao diện dùng chung

- [ ] Tạo test/live-editor.js kiểm tra A,A,B,A thành A,B,A, giới hạn 50, câu mới đến khi đang sửa, phản hồi tìm kiếm đảo thứ tự và lỗi lưu. Chạy node test/live-editor.js.
- [ ] Tạo src/editor/live.js và đăng ký trong ASSETS. Thêm bảng Đang chơi mặc định tắt ở src/editor/index.html. Nối src/editor/editor.js với lịch sử trong tab, tìm khi chọn câu hoặc gửi truy vấn sửa tay. Chỉ hiện kết quả của yêu cầu mới nhất.
- [ ] Dùng lại entryView và PATCH /translations với id, expected_value, revision. Giữ bản nháp riêng khi xung đột, cho tải lại để đối chiếu. Kiểm thử placeholder sai và không ghi khi chưa bấm Lưu. Hiện hướng dẫn thoát game và launcher cho NIKKE.

## 3. OCR cục bộ

- [ ] Viết test/live-ocr.js với stream và worker giả. Chạy node test/live-ocr.js cho các ca từ chối quyền, sai loại nguồn, đổi kích thước, khung không đổi, worker chậm, thiếu model và dừng giữa lúc nhận dạng.
- [ ] Khóa phiên bản Tesseract.js, core và dữ liệu vie, eng trong package.json và package-lock.json. Kiểm tra giấy phép, ghi THIRD-PARTY.md. Phục vụ worker, WASM và model bằng danh sách đường dẫn cố định trong server.js, không sao chép nhị phân vào từng project.
- [ ] Thêm src/editor/ocr.js vào ASSETS. Chỉ nhận cửa sổ qua getDisplayMedia với audio tắt. Quy đổi vùng chọn từ preview sang pixel thật. Sau Bắt đầu, mỗi giây chỉ nhận dạng vùng đổi khi worker rảnh. Chuyển text sang live.js, không ghi ảnh. Dừng track, timer và worker khi tắt, lỗi, đổi kích thước hoặc pagehide. Bỏ kết quả phiên cũ.
- [ ] Thử ảnh hội thoại tiếng Việt tự tạo trong trình duyệt chặn mạng ngoài localhost. Xác nhận có thể tìm tay khi OCR lỗi.

## 4. Phiên Hook offline

- [ ] Tạo test/live-hook.js với controller giả. Chạy node test/live-hook.js cho chuỗi lặp, đổi PID, sai đường dẫn, thiếu metadata, NIKKE và Reverse:1999. Xác nhận không gọi attach, spawn hoặc inject khi bị chặn.
- [ ] Trong src/runtime/frida-ctrl.js thêm bộ đệm 50 sự kiện đánh số trước lọc trùng, đặt lại theo phiên. Lưu font cùng enc và file sau inject thành công. Kiểm tra node test/inject.js và node test/elevated.js.
- [ ] Tạo src/editor/live-hook.js xác minh phiên, exe, game, hook capture và project đã inject. Từ src/cli/cli.js thêm /editor mở startEditor(project, {liveHook}) trên phiên hiện tại. Thiếu dữ liệu xác minh chỉ cung cấp OCR. Hủy liên kết khi detach hoặc đổi phiên.
- [ ] Trong server.js thêm POST /live/events nhận con trỏ, kiểm tra origin và token như PATCH. Trong live.js chỉ polling khi người dùng xác nhận offline và bật Hook, dừng khi mất phiên. Test tab độc lập, sai token và sai origin.
- [ ] PATCH chỉ xử lý yêu cầu nạp lại khi tab bật Hook, đúng phiên và lưu thành công. Tuần tự hóa nạp lại từ project hợp nhất qua bộ lọc runtime, giữ encoding và font. Xác minh lại phiên trước inject. Test xung đột không inject, lỗi inject vẫn báo đã lưu, hai lần lưu liên tiếp cho kết quả mới nhất.

## 5. Kiểm tra phát hành

- [ ] Đăng ký các test mới vào npm test. Chạy npm test và npm pack --dry-run, kiểm tra editor trong bản cài sạch có đủ tài nguyên OCR.
- [ ] Thử cửa sổ mẫu với OCR và phiên giả với Hook. Kiểm tra dừng chia sẻ, sửa đúng dòng, tải lại và editor cũ. Ghi giới hạn chưa kiểm thử thực tế.
- [ ] Cập nhật README.md cho hai luồng, quyền chụp, cách dừng, giới hạn cập nhật và cách áp dụng NIKKE sau khi thoát. Chạy git diff --check.

## Review Focus

1. Dòng trùng trong parts phải cập nhật đúng ID (mục 1–2).
2. Bản nháp còn nguyên khi nhận câu mới hoặc lưu xung đột (mục 2).
3. Worker đang chạy không trả câu sau khi dừng (mục 3).
4. Phiên bị thay giữa lưu và nạp phải chặn inject (mục 4).
5. Thiếu asset trong bản cài phải được phát hiện khi thử offline (mục 5).
