## Riêng cho NIKKE

Skill chi tiết: `game-nikke`. Bảng có dạng nguồn `nikke-locale/download/<Bảng>.lsc`, mã câu `<Bảng>:<khóa>`.

**Thứ tự nên làm** (người dùng có thể đổi):

1. `Locale_System`: nút, menu, thông báo. Người chơi thấy nhiều nhất mà số dòng ít.
2. `Locale_Tutorial`, `Locale_MainQuest`, `Locale_Item`, `Locale_Skill`, `Locale_Outpost`: giao diện và mô tả.
3. `Locale_MainScenario`, cảnh `d_main_<chương>_<màn>_…`: cốt truyện chính, theo thứ tự chương.
4. `Locale_Character`, `Locale_Counseling`, `Locale_NikkeEpisode`, rồi `Locale_SubScenario`, sự kiện và phần còn lại.

**Lời thoại không kèm tên người nói.** Phải suy ra từ cả cảnh, nên luôn dịch trọn cảnh:

- Lấy một cảnh: `translation_batch {locator: "Locale_MainScenario:d_main_30_01_s_*", only: "all", limit: 200}`, dịch xong rồi tới `…_e_*`. `_s_` là trước trận, `_e_` là sau trận; danh sách xếp `_e_` trước nên đừng lấy gộp. Trong mỗi phần, các dòng theo đúng thứ tự trong game.
- Lời dẫn chuyện nằm lẫn giữa lời thoại và thường ở ngôi thứ ba ("Marian starts walking alone."); đừng dịch thành lời của nhân vật.
- Đọc cảnh liền trước khi mở đầu không rõ ai đang nói.

**Quy ước:** `{AccountData.NickName}` là tên người chơi, giữ nguyên. Tên nhân vật, tiểu đội, hãng (Elysion, Missilis, Tetra, Pilgrim) giữ nguyên. Mô tả kỹ năng phải giữ đúng con số, điều kiện, thời gian và mục tiêu.

**Kiểm tra và cài:** `nikke_apply {}` chỉ kiểm tra, dùng thoải mái. `nikke_apply {apply: true, accept_ban_risk: true}` và `nikke_restore` thay file của một game online có chống gian lận, có thể khiến tài khoản bị khóa: chỉ chạy khi người dùng yêu cầu rõ và đã đóng game. Đóng gói cho người khác: `release_package {}`, cũng chỉ khi được yêu cầu.
