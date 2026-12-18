# Chỉnh bản dịch khi chơi game (#29)

## Phạm vi
Bổ sung bảng “Đang chơi” vào editor localhost. Người dịch bật theo dõi, chọn câu gần đây, đối chiếu nguyên văn và sửa bản dịch. Mặc định tắt. Hai nguồn dữ liệu dùng chung lịch sử và thao tác sửa.

## OCR cho NIKKE, Reverse:1999 và game khác
Trình duyệt yêu cầu người dùng chia sẻ riêng cửa sổ game, không lấy âm thanh. Từ ảnh xem trước, khoanh vùng thoại. Chỉ khi bấm Bắt đầu mới đọc vùng đó mỗi giây, bỏ khung không đổi, tối đa một lần nhận dạng đang chạy. Dừng khi người dùng tắt chia sẻ, đóng trang hoặc kích thước thay đổi. Giải phóng stream và worker. Không lưu ảnh, không gửi ra ngoài máy.
Chọn Tesseract.js chạy trong worker với dữ liệu vie và eng đóng gói cục bộ, kiểm tra giấy phép khi đóng gói. Nếu không chụp được, thiếu dữ liệu hoặc OCR sai, cho nhập/sửa văn bản tìm kiếm thủ công. Không tự chuyển qua Hook. Không truy cập tiến trình, ghi cache hay tự chạy apply. Với NIKKE, thông báo sau lưu rằng phải thoát game và launcher rồi áp dụng lại bảng dịch.

## Tìm và sửa
Lưu 50 câu gần nhất trong bộ nhớ tab, gộp trùng liên tiếp. Chỉ tìm khi chọn câu. Đối chiếu cả nguyên văn và bản dịch trên toàn project kể cả parts, chuẩn hóa Unicode NFC, khoảng trắng và chữ hoa thường, ưu tiên khớp toàn câu rồi khớp chuỗi con. Hiện nhiều kết quả kèm khóa và ngữ cảnh, cho sửa truy vấn khi không khớp. Người dùng chọn dòng và bấm Lưu. Không ghi tự động từ OCR. Dùng PATCH /translations hiện có với revision và kiểm tra placeholder. Giữ bản nháp khi có xung đột, yêu cầu tải lại và đối chiếu. Câu mới không thay đổi dòng đang sửa.

## Hook cho game offline
Chỉ mở từ lệnh /editor trong phiên CLI đã gắn Frida có hook bắt câu và đã inject bản dịch cùng project. Không tạo kết nối Frida mới. Người dùng xác nhận game offline và bật riêng trong editor. Khóa phía server với NIKKE, Reverse:1999 hoặc không xác định được project và tiến trình đích. Đối chiếu cả đường dẫn exe và thông tin game của project. Editor độc lập chỉ có OCR.
Đọc sự kiện capture hiện có theo thứ tự qua API localhost có kiểm tra token và origin, không xóa hàng đợi chung. Khi lưu thành công, nạp lại dữ liệu project đã hợp nhất bằng cơ chế inject hiện có, giữ tùy chọn font và encoding. Nếu mất phiên hoặc nạp lỗi, giữ file đã lưu và báo rõ trạng thái. Không đảm bảo câu đã vẽ cập nhật trước khi game hiển thị lại. Tắt theo dõi không đóng game.

## Kiểm chứng
Kiểm thử tìm dòng tiếng Việt, trùng câu, parts lớn, xung đột và placeholder. Dùng nguồn ảnh giả và fixture tiếng Việt để kiểm tra OCR offline, từ chối quyền, dừng và xử lý lỗi. Dùng Frida giả kiểm tra chặn game online, sai phiên, lưu lỗi không inject và nạp lại thành công. Kiểm thử editor bằng cửa sổ mẫu, không dùng tài khoản game online. Cập nhật README về quyền chia sẻ, giới hạn và quy trình áp dụng.

## Giới hạn tích hợp
Quy tắc chặn áp dụng cho tính năng mới. Các lệnh Frida độc lập vẫn giữ hành vi cũ. Hướng dẫn NIKKE chỉ dùng na-hook translate edit --project với OCR, tuyệt đối không yêu cầu attach trước. Kiểm tra lại danh tính phiên trước mỗi lần nạp. Phiên không cung cấp đủ thông tin để xác minh chỉ dùng OCR.
Controller hiện lọc trùng toàn phiên. Bổ sung bộ đệm riêng có số thứ tự trước bước lọc trùng để giữ được chuỗi A, B, A và không ảnh hưởng xuất capture. Lưu thêm tùy chọn font của lần inject thành công để dùng khi nạp lại.
