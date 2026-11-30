# Feature Specification: Quy trình Việt hóa game theo project

**Feature Branch**: `main`

**Created**: 2026-11-29

**Status**: Draft

**Input**: Dùng na-hook bằng CLI hoặc AI agent để khám phá và trích xuất dữ liệu game với ít lần quét, dịch qua giao diện HTML/JavaScript hoặc qua agent, lưu skill theo từng game và phát hành bộ cài Việt hóa Windows.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Khám phá game từ thư mục project (Priority: P1)

Người làm Việt hóa chuẩn bị một thư mục project riêng và chỉ định thư mục cài game. Họ có thể thao tác bằng CLI hoặc để OpenCode, Codex hay agent MCP tương đương dùng skill chung để khám phá và truy xuất đúng dữ liệu.

**Why this priority**: Chọn đúng game và tìm nhanh nguồn dữ liệu quyết định công sức ở mọi bước sau.

**Independent Test**: Dùng một project trống và một bộ tệp game có đường dẫn chứa dấu cách. Chạy luồng khám phá bằng CLI và bằng agent từ hai thư mục khởi chạy khác nhau.

**Acceptance Scenarios**:

1. **Given** một bản na-hook có thể cài đặt và hai đường dẫn hợp lệ, **When** người dùng làm theo hướng dẫn thiết lập hoặc cấu hình công cụ MCP cho agent, **Then** cả hai giao diện xác nhận thư mục project và thư mục game, trả hồ sơ nhất quán về tệp chạy, engine hoặc runtime và kiến trúc, đồng thời lưu kết quả trong project. Kết quả chỉ rõ thông tin chưa xác định và cách xác minh.
2. **Given** project đã có danh mục hợp lệ, **When** người dùng đổi bộ lọc, đọc trang kế tiếp hoặc mở phiên agent mới để truy vấn cùng game, **Then** công cụ dùng lại danh mục, tuân thủ giới hạn đầu ra và cung cấp thông tin để tiếp tục truy vấn.
3. **Given** một nguồn dữ liệu đã được nhận diện cho game được hỗ trợ, **When** người dùng hoặc agent yêu cầu trích xuất nguồn đó, **Then** các chuỗi thu được nằm trong project và thư mục cài game vẫn ở trạng thái ban đầu.
4. **Given** đường dẫn bị thiếu, sai hoặc trỏ nhầm sang project, **When** người dùng bắt đầu khám phá, **Then** na-hook chỉ rõ đường dẫn nào cần sửa trước khi quét.
5. **Given** thư mục thử Unreal chứa client Win64 cùng launcher và trình gỡ x86, hoặc thư mục thử Unity IL2CPP chứa crash handler, plugin CEF và dấu hiệu tolua/HybridCLR, **When** người dùng lập hồ sơ bằng CLI hoặc MCP, **Then** hồ sơ chỉ rõ tệp chạy chính, kiến trúc đọc từ tệp đó và dấu hiệu cho từng engine hoặc runtime. Dấu hiệu chưa đủ được báo là chưa xác định. *(#1, #2, #3)*
6. **Given** tệp PE mẫu có thông tin import và export đã biết, **When** người dùng yêu cầu thông tin tệp, **Then** kết quả phân biệt tên DLL, tên hàm nhập và hàm xuất. Khi thiếu một bảng, công cụ giữ phần thông tin hợp lệ và nêu lý do. *(#1, #2, #3)*
7. **Given** agent gửi nhiều yêu cầu trong cùng phiên, gồm hồ sơ game, thông tin PE và một yêu cầu lỗi, **When** công cụ trả kết quả, **Then** từng phản hồi có đúng ID và dữ liệu của nó. Hồ sơ hợp lệ luôn có nội dung và dữ liệu có cấu trúc luôn đọc được trong giới hạn đầu ra. *(#3)*
8. **Given** người dùng chỉ định ứng dụng thử offline được phép bằng PID hoặc tên, **When** công cụ tra cứu tiến trình hoặc Windows từ chối thao tác, **Then** kết quả ghi rõ đích, bước thất bại, mã lỗi nếu có và bước tiếp theo. Nếu tên trùng, công cụ đưa ra các lựa chọn và yêu cầu PID. *(#1, #2, #3)*

---

### User Story 2 - Dịch thủ công hoặc bằng AI trên cùng dữ liệu (Priority: P2)

Sau khi trích xuất, người dịch mở giao diện HTML/JavaScript do na-hook tạo trong project để xem chuỗi gốc và nhập bản dịch. Họ cũng có thể giao một phần hoặc toàn bộ công việc cho AI agent để tiếp tục từ bản dịch đã lưu.

**Why this priority**: Người dịch chuyển qua lại giữa trình duyệt và agent mà giữ được kết quả đã làm.

**Independent Test**: Dùng một bộ dữ liệu dịch có chuỗi tiếng Việt và thẻ định dạng. Dịch một mục trong trình duyệt, một mục qua agent, rồi mở lại dữ liệu ở cả hai giao diện.

**Acceptance Scenarios**:

1. **Given** một lần trích xuất thành công, **When** người dịch mở giao diện trong project, sửa một chuỗi và lưu, **Then** agent đọc được bản dịch mới cùng với chuỗi gốc và định danh của nó.
2. **Given** bộ dữ liệu đã có bản dịch thủ công, **When** agent cập nhật một nhóm mục khác, **Then** giao diện hiển thị các cập nhật và bản dịch đã lưu của các mục còn lại.
3. **Given** một bản dịch thiếu biến giữ chỗ bắt buộc hoặc dữ liệu nhập không hợp lệ, **When** người dịch hoặc agent nộp dữ liệu, **Then** công cụ chỉ ra mục và lỗi cụ thể, đồng thời giữ dữ liệu hợp lệ đã lưu của mục đó.

---

### User Story 3 - Lưu skill theo game và xử lý bản cập nhật (Priority: P2)

Người làm Việt hóa lưu bộ skill trong project sau khi đã trích xuất thành công và có DLL proxy tương thích đã được kiểm chứng. Trong một phiên mới, agent đọc skill riêng để xác minh bản cập nhật hoặc DLC và chạy lại các bước còn phù hợp.

**Why this priority**: Skill lưu lại kết quả thực nghiệm để mỗi bản cập nhật chỉ cần xử lý phần thay đổi.

**Independent Test**: Dùng một project đã trích xuất với DLL proxy tương thích. Tạo skill, mở phiên agent mới, rồi dùng một bản game thử có một nguồn DLC mới và một nguồn cũ thay đổi.

**Acceptance Scenarios**:

1. **Given** project có kết quả trích xuất đã xác minh và một DLL proxy tương thích đã được kiểm chứng, **When** người dùng hoàn tất khảo sát game, **Then** project chứa bộ skill riêng ghi nhận diện game, phiên bản đã thử, nguồn dữ liệu, bước trích xuất, điều kiện dùng DLL và cách kiểm tra lại. Agent mới được chỉ tới tài liệu và dữ liệu cần dùng từ project.
2. **Given** skill riêng áp dụng được và DLC chỉ thay đổi các nguồn có thể xác định, **When** agent cập nhật bản Việt hóa, **Then** agent dùng lại hồ sơ và quy trình phù hợp, chỉ khảo sát các nguồn liên quan, giữ bản dịch còn khớp, thêm chuỗi mới và đánh dấu mục có nguyên văn thay đổi để người dịch xem lại.
3. **Given** dấu hiệu nhận diện trong skill không còn khớp, **When** agent chạy lại quy trình, **Then** agent báo phần cần xác minh, dùng hướng dẫn chung cho phạm vi đó và nêu lý do nếu cần quét toàn bộ để khôi phục danh mục.

---

### User Story 4 - Phát hành, cài và gỡ bản Việt hóa (Priority: P3)

Người làm Việt hóa build DLL proxy cho game hoặc chọn một DLL đã có và kiểm tra khả năng tương thích trước khi đóng gói. Người chơi nhận một bộ cài Windows có icon của game, chọn đường dẫn rồi dùng nút **Cài đặt Việt hóa** hoặc **Gỡ cài đặt**.

**Why this priority**: Người chơi có thể áp dụng bản dịch và hoàn tác ngay trên bộ cài.

**Independent Test**: Dùng dữ liệu dịch hợp lệ, hai bản game thử có thông tin tương thích khác nhau và một DLL proxy mẫu đã kiểm chứng. Thử cả hai nguồn DLL, cài đúng game, mở game để kiểm tra một chuỗi và gỡ bản cài. So sánh tệp game trước và sau.

**Acceptance Scenarios**:

1. **Given** dữ liệu dịch hợp lệ và một bộ proxy được build cho game hoặc chọn từ project, **When** người dùng đóng gói một DLL đã xác minh, **Then** project nhận một tệp Windows `.exe` mang icon game, có ô chọn đường dẫn và hai nút cài, gỡ.
2. **Given** thư mục đích đúng phiên bản, **When** người chơi bấm cài, **Then** bộ cài báo kết quả và bản dịch hiển thị trong game. Khi bấm gỡ, bộ cài hoàn tác các thay đổi của lần cài, bảo toàn tệp có từ trước và dữ liệu project.
3. **Given** bộ DLL sai kiến trúc, runtime hoặc phiên bản, dữ liệu dịch lỗi, hoặc thư mục đích sai game, **When** người dùng đóng gói hoặc cài, **Then** bước tương ứng dừng và báo mục cần sửa trước khi phát hành bộ cài hoặc thay đổi thư mục đích.
4. **Given** thư mục đích có tệp trùng tên chưa thuộc bản Việt hóa hoặc thao tác cài gặp lỗi giữa chừng, **When** bộ cài xử lý tình huống, **Then** tệp có sẵn được bảo toàn và người chơi nhận được thông tin về trạng thái cài đặt cũng như cách tiếp tục hoặc hoàn tác.

---

### Edge Cases

- Hai game có thư mục cùng tên hoặc có nhiều tệp chạy. Người dùng có thể kiểm tra và xác nhận đúng game trước khi lưu hồ sơ hoặc đóng gói.
- Danh mục bị thiếu, lỗi hoặc cũ sau khi game cập nhật. Công cụ nêu phạm vi cần xác minh thêm và chỉ tạo lại toàn bộ danh mục khi kiểm tra cục bộ chưa đủ.
- Engine, nguồn dữ liệu hoặc DLL proxy chưa được hỗ trợ. Công cụ báo bước còn thiếu, giữ lại kết quả khám phá và chưa đánh dấu skill hoặc bộ cài là đã kiểm chứng.
- Trích xuất lại gặp chuỗi trùng, chuỗi mới và chuỗi cũ đã đổi. Dữ liệu đã dịch còn khớp được bảo toàn, mục có nguyên văn thay đổi được đưa vào danh sách cần xem lại.
- Game đang chạy, tệp bị khóa hoặc người chơi cài, gỡ lại. Bộ cài báo lý do nếu chưa thể hoàn tất và lần chạy lại xử lý đúng trạng thái đã ghi nhận.
- Hai tiến trình trùng tên, tiến trình đã thoát hoặc Windows không cho tra cứu. Kết quả ghi rõ tình trạng quan sát được và mức độ chắc chắn của chẩn đoán.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: na-hook PHẢI có hướng dẫn cài đặt và thiết lập riêng cho CLI và agent MCP. Cả hai giao diện PHẢI cho phép chọn đường dẫn thư mục cài game khi làm việc từ project, xử lý đường dẫn có dấu cách và hiển thị rõ hai vị trí trước khi khám phá. *(US1.1, US1.4)*
- **FR-002**: Công cụ PHẢI phân biệt tệp chạy, engine, runtime và kiến trúc giữa các game đã nhận diện. CLI và MCP PHẢI trả các kết luận nhất quán với cùng nguồn, chỉ ra phần chưa xác định và cho phép người dùng xác nhận lại game hoặc tệp chạy. *(US1.1)*
- **FR-003**: Công cụ PHẢI lưu hồ sơ và danh mục trong project, dùng lại qua các phiên khi còn hợp lệ và cho phép lọc, phân trang với giới hạn đầu ra. Agent PHẢI nhận đủ thông tin về kết quả còn lại và bước truy vấn tiếp theo. *(US1.2, US3.3)*
- **FR-004**: Với game được hỗ trợ, thao tác trích xuất PHẢI lưu các chuỗi từ nguồn được chọn trong project. Khám phá, trích xuất, dịch và build PHẢI giữ thư mục cài game ở chế độ chỉ đọc. *(US1.3)*
- **FR-005**: na-hook PHẢI cung cấp skill chung cho lần khảo sát đầu và sinh skill riêng trong project sau khi đã xác minh được kết quả trích xuất và proxy tương thích. Skill riêng PHẢI ghi nhận diện, nguồn, thao tác đã chạy thành công, điều kiện tương thích và cách xác minh tại phiên sau. *(US1.1, US3.1)*
- **FR-006**: Luồng cập nhật PHẢI ưu tiên skill riêng và hồ sơ đã có. Khi phát hiện khác biệt, công cụ PHẢI xác minh nguồn liên quan trước, báo phần thiếu căn cứ và nêu lý do khi cần quét toàn bộ danh mục. *(US3.2, US3.3)*
- **FR-007**: Sau khi trích xuất thành công, na-hook PHẢI tạo giao diện dịch HTML/JavaScript trong project để hiển thị nguyên văn, cho phép chỉnh sửa, lưu và mở lại bản dịch. Công cụ cho agent PHẢI đọc và cập nhật cùng bộ dữ liệu theo nhóm mục được chọn. *(US2.1, US2.2)*
- **FR-008**: Hai cách chỉnh sửa PHẢI bảo toàn định danh chuỗi, chuỗi gốc, biến giữ chỗ và thẻ bắt buộc. Công cụ PHẢI chỉ rõ lỗi theo mục và giữ bản hợp lệ đã lưu khi từ chối một mục lỗi. *(US2.2, US2.3)*
- **FR-009**: Mỗi lần trích xuất bổ sung PHẢI giữ bản dịch của các mục còn khớp cả định danh lẫn nguyên văn, thêm mục mới và đánh dấu mục có nguyên văn thay đổi để xem lại. *(US3.2)*
- **FR-010**: Người dùng PHẢI có thể build proxy cho game hoặc chọn proxy có sẵn. Trước khi đóng gói, na-hook PHẢI kiểm tra dữ liệu dịch và xác minh proxy theo game, kiến trúc, runtime và phiên bản đã ghi nhận. Bước đóng gói PHẢI dừng nếu kiểm tra thất bại. *(US4.1, US4.3)*
- **FR-011**: Bộ cài PHẢI là tệp `.exe` mang icon của game, có ô chọn thư mục cài game, nút **Cài đặt Việt hóa**, nút **Gỡ cài đặt** và phản hồi sau mỗi thao tác. *(US4.1, US4.2)*
- **FR-012**: Chỉ thao tác cài hoặc gỡ do người chơi chủ động chọn mới được thay đổi thư mục game. Bộ cài PHẢI kiểm tra danh tính, phiên bản và khả năng ghi vào thư mục đích trước khi thay đổi. *(US4.2, US4.3)*
- **FR-013**: Bộ cài PHẢI ghi nhận thay đổi thuộc lần cài của mình, xử lý lỗi và thao tác lặp theo trạng thái đã ghi nhận. Gỡ cài đặt PHẢI hoàn tác những thay đổi đó và bảo toàn tệp có sẵn cùng dữ liệu project. *(US4.2, US4.4)*
- **FR-014**: Hồ sơ PHẢI xác nhận tệp chạy được phân tích và căn cứ chọn tệp. Kết luận kiến trúc PHẢI dùng tệp được chọn. Dấu hiệu engine, IL2CPP, Mono, Lua/tolua và HybridCLR PHẢI được phân biệt. Plugin CEF riêng lẻ hoặc thông tin runtime chưa xác định chưa đủ để kết luận Electron hoặc Mono. *(US1.5)*
- **FR-015**: Thông tin PE PHẢI phân biệt tên DLL nhập, hàm hoặc ordinal nhập và hàm xuất. Công cụ PHẢI trả phần đọc được và nêu lý do cho phần thiếu khi dữ liệu không hợp lệ hoặc thiếu bộ đọc tùy chọn. *(US1.6)*
- **FR-016**: MCP PHẢI cô lập kết quả và lỗi theo ID yêu cầu khi nhận nhiều lệnh trong một phiên. Phản hồi thành công có cấu trúc PHẢI có nội dung, nằm trong giới hạn và phân tích được. *(US1.7)*
- **FR-017**: Với ứng dụng offline được phép, công cụ PHẢI hỗ trợ chọn tiến trình theo PID hoặc tên Windows không phân biệt hoa thường, có thể bỏ đuôi `.exe`. Lỗi PHẢI phân biệt tra cứu không thấy, trùng tên, tra cứu bị từ chối, yêu cầu quyền cao hơn, bị từ chối khi thao tác và lỗi nạp thành phần runtime hoặc tiến trình thoát. Giữ mã lỗi gốc khi nhận được. Mọi thao tác dùng quyền truy cập hiện có và lựa chọn rõ ràng của người dùng. *(US1.8)*

### Key Entities *(include if feature involves data)*

- **Project Việt hóa** — thư mục làm việc của một game, liên kết tới thư mục cài game và chứa hồ sơ, danh mục, dữ liệu dịch, bộ skill cùng đầu ra phát hành.
- **Hồ sơ và danh mục game** — thông tin nhận diện, dấu hiệu phiên bản, tệp chạy, nguồn dữ liệu, phạm vi và tình trạng của lần khảo sát.
- **Mục dịch** — định danh, nguyên văn, bản dịch, biến giữ chỗ, thẻ định dạng và trạng thái cần xem lại.
- **Skill theo game** — quy trình trích xuất và kiểm chứng đã dùng được, liên kết tới dữ liệu trong project và phạm vi tương thích đã biết.
- **Bộ phát hành Việt hóa** — bộ cài và dữ liệu phát hành cho phiên bản game được hỗ trợ, cùng thông tin dùng để kiểm tra và hoàn tác lần cài.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Trên cùng một game thử và thư mục project riêng, cả hai cách thao tác xác nhận đúng game và tạo hồ sơ có kết luận nhất quán. Qua ba truy vấn lọc hoặc phân trang sau khi đã có danh mục hợp lệ, kể cả từ phiên mới, mỗi trang tuân thủ giới hạn đã yêu cầu và số lần quét lại toàn bộ bằng 0.
- **SC-002**: Với bộ thử đã ghi danh mục và một DLC thêm một nguồn văn bản, đổi một nguồn cũ và giữ nguyên các nguồn khác, lần xử lý từ skill riêng giữ 100% bản dịch của các mục còn khớp, thu đủ chuỗi thử mới và đánh dấu mọi mục có nguyên văn thay đổi. So với lần khảo sát từ đầu trên cùng phiên bản game và cùng agent, luồng tái sử dụng giảm ít nhất 30% thời gian khám phá và 30% tổng số byte văn bản khám phá agent nhận. Mỗi số đo là trung vị của ba lần chạy trên cùng máy.
- **SC-003**: Trong kịch bản chuyển giữa người dịch và agent, hai cách thao tác đọc lại được 100% bản dịch hợp lệ đã lưu. Công cụ từ chối toàn bộ mục thử thiếu biến bắt buộc ở cấp mục. Người dịch xác định đúng mục và biến cần sửa dựa trên thông báo hiển thị.
- **SC-004**: Trên một game thử tương thích, chạy thành công cả hai luồng build mới và tái sử dụng proxy, xác nhận một chuỗi dịch hiện trong game sau mỗi lần cài và đối chiếu toàn bộ tệp game về trạng thái trước cài sau khi gỡ. Bộ cài không thay đổi thư mục game trong mọi ca thử sai game hoặc sai phiên bản.
- **SC-005**: Bộ hồi quy Windows xác nhận đúng EXE và kiến trúc trên hai bộ tệp Unreal/Unity, trả đúng dữ liệu PE mẫu, giữ riêng mọi phản hồi trong nhóm bốn yêu cầu MCP và phân loại đúng từng lỗi mô phỏng trên ứng dụng thử được phép.

## Assumptions

- Phạm vi là game Windows chơi đơn hoặc offline có nguồn văn bản và cách xác minh tương thích đã biết. Người làm Việt hóa có bản game thử và các công cụ trích xuất hoặc build cần thiết cho game được chọn.
- Một project phục vụ một game. Khi game cập nhật, người dùng tiếp tục từ project đó và chỉ định lại đường dẫn cài nếu nó thay đổi.
- Phiên đầu dùng hướng dẫn chung. Phiên sau có thể bắt đầu từ skill trong project. Hướng dẫn chỉ rõ cách nạp skill cho agent đang dùng nếu agent cần người dùng chỉ định vị trí.
- Mốc giảm 30% là mục tiêu nghiệm thu ban đầu cho một DLC thử đại diện. Đo văn bản đầu vào theo byte UTF-8 để dùng cùng một thước đo khi các agent có cách đếm token khác nhau.
- Dùng bộ tệp mô phỏng cấu trúc game và ứng dụng offline do dự án kiểm soát để nghiệm thu hồi quy. Các báo cáo từ bản `0.3.4` cung cấp triệu chứng và kết quả mong đợi. [Issue #1](https://github.com/ngocanh0202/na-hook/issues/1), [issue #2](https://github.com/ngocanh0202/na-hook/issues/2), [issue #3](https://github.com/ngocanh0202/na-hook/issues/3).
