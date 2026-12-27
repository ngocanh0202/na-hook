# Phép thử catalog NIKKE: game có nhận catalog đã sửa không?

Phép thử này trả lời một câu hỏi: **NIKKE PC có từ chối mọi `catalog.ndb` khác bản gốc hay không**. Câu trả lời quyết định na-hook còn có thể cài bản dịch tiếng Việt bằng cách sửa tệp của game hay không.

Script: [`src/py/nikke_header_probe.py`](../src/py/nikke_header_probe.py). Đây là một tệp Python độc lập, không cần cài na-hook trên máy chơi game.

## Kết luận hiện tại

Không cần chạy phép thử này để dùng na-hook nữa. Kiểm tra ngoại tuyến cho thấy phần cuối của mọi tệp `.nds` có dạng chữ ký Ed25519 và `GameAssembly.dll` có gọi `crypto_sign_verify_detached`; trên máy thử, game cũng đã từ chối catalog bị sửa. na-hook coi các tệp có chữ ký là không sửa được, và cài bản dịch qua một `sqlite3.dll` trung gian (xem mục "Việt hóa NIKKE PC" trong README); cách này đã hiện được cốt truyện chính tiếng Việt trong game ngày 27/12/2026. Phép thử được giữ lại để xác nhận trực tiếp trong game khi cần; bản thân nó chưa được chạy trong game.

## Vì sao cần thử

Với na-hook 0.11.16, `na-hook nikke apply --all` báo đã cài, nhưng lần mở game tiếp theo NIKKE báo `database disk image is malformed` khi mở `saus/catalog.ndb`, rồi chuyển sang ResourceRepair và tải lại catalog gốc.

Kết quả kiểm tra ngoại tuyến trên một catalog thật của game:

- Catalog do na-hook dựng lại đúng định dạng: header NKDB, segment 32 KiB (bằng page SQLite), `user_version=1` và `integrity_check` đều như bản gốc. Một bộ đọc .NET viết theo cách game mở catalog (giải mã NKDB, `sqlite3_deserialize` READONLY, `PRAGMA user_version`) vẫn mở được nó.
- Game ký các tệp này: `catalog.ndb` có `catalog.ndb.nds` đi kèm, và mỗi `Locale_*.lsc` cùng `asset-catalog.cat` đều có một tệp `.nds` 96 byte. na-hook không thể tạo chữ ký mới.
- Game đặt tên tệp trong `raw/` theo Unity Hash128 (SpookyHash V2) của nội dung tệp, còn na-hook 0.11.16 dùng MD5.

Còn thiếu một bằng chứng: chưa biết game từ chối vì kiểm chữ ký/toàn vẹn, hay vì một lỗi khác của na-hook. Phép thử này tách hai khả năng đó ra.

## Phép thử làm gì

Script tạo một catalog **gần như y hệt bản gốc**. Sau khi giải mã, nó chỉ khác 8 byte trong header SQLite: bộ đếm thay đổi (offset 24) và bản sao của nó (offset 92). Đó cũng là những byte SQLite tự đổi sau mỗi lần ghi. Mọi bảng, dòng và page đều giữ nguyên, các segment NKDB sau segment đầu giữ nguyên cả phần dữ liệu nén.

- Nếu game **vẫn đòi Repair**: game từ chối mọi catalog khác bản gốc. Không thể cài bản dịch bằng cách sửa catalog.
- Nếu game **vào được tới sảnh**: game không từ chối catalog chỉ vì nó bị sửa. Lỗi lần trước nằm ở cách na-hook tạo bản vá (ví dụ MD5 thay cho Hash128), và còn hướng để sửa.

## Rủi ro

- Trường hợp xấu nhất giống lần gặp lỗi trước: game báo lỗi tài nguyên, chạy Repair và tải lại catalog gốc (khoảng 30 KB).
- Script không chèn mã vào game, không đụng tới tài khoản và không gửi dữ liệu đi đâu.
- Script chỉ ghi vào `catalog.ndb` (qua tệp tạm `catalog.ndb.probe-tmp` đặt cạnh nó) và vào thư mục trạng thái `%LOCALAPPDATA%\nikke-header-probe`. Bản sao lưu catalog gốc nằm trong thư mục trạng thái đó.
- `restore` chỉ ghi khi catalog đang cài đúng là bản thử. Nếu game đã tự sửa hoặc cập nhật catalog, script để nguyên.

## Cần chuẩn bị

- Máy Windows đã cài NIKKE PC, cấu trúc thư mục mặc định: `<thư mục cài>\NIKKE\game\nikke.exe` và `<thư mục cài>\Unity\com_proximabeta_NIKKE\...`.
- Python 3.11 trở lên và PyCryptodome: `python -m pip install pycryptodome` (na-hook đã yêu cầu sẵn cho NIKKE).
- Catalog đang cài phải là **bản gốc của game**. Nếu còn bản vá na-hook, chạy `na-hook nikke restore <project>` trước (hoặc để game Repair). Script tự kiểm tra và từ chối nếu tên tệp trong `raw/` không khớp Hash128 của nội dung.
- Không cập nhật game giữa chừng. Nếu launcher đòi tải bản cập nhật, cập nhật xong rồi mới làm phép thử.

`<thư mục game>` trong các lệnh dưới là thư mục chứa `nikke.exe` và `nikke_Data`, chính là `game_root` trong `na-hook.project.json` của project NIKKE.

## Lấy script

Trên máy có game, chọn một trong hai cách:

```powershell
# Cách 1: tải đúng một tệp (nhánh feat/nikke-catalog-probe; sau khi gộp thì đổi thành main)
Invoke-WebRequest -OutFile nikke_header_probe.py `
  https://raw.githubusercontent.com/ngocanh0202/na-hook/feat/nikke-catalog-probe/src/py/nikke_header_probe.py

# Cách 2: dùng bản clone của repo
git fetch origin
git switch feat/nikke-catalog-probe
cd src/py
```

## Các bước

1. **Đóng NIKKE và launcher.**
2. **Chuẩn bị** (chỉ đọc, không đụng vào game):

   ```powershell
   python nikke_header_probe.py prepare "<thư mục game>"
   ```

   Lệnh in kích thước và SHA-256 của hai catalog, các byte khác nhau (luôn nằm trong `[24..27, 92..95]`), kết quả kiểm tra Hash128, số tệp có chữ ký `.nds`, và có `catalog.ndb.nds` hay không.

3. **Cài bản thử:**

   ```powershell
   python nikke_header_probe.py install "<thư mục game>"
   ```

4. **Mở NIKKE qua launcher như bình thường.** Chờ tới khi vào được sảnh, hoặc tới khi game báo lỗi tài nguyên hay đòi Repair. Nếu game đòi Repair, cứ để game sửa: đó chính là kết quả cần biết. Sau đó đóng game.
5. **Xem kết quả:**

   ```powershell
   python nikke_header_probe.py status "<thư mục game>"
   ```

   Lệnh đọc `Player.log` và `Player-prev.log` trong `%USERPROFILE%\AppData\LocalLow\com.proximabeta\NIKKE` (hoặc `com_proximabeta`), chỉ tính các log được ghi trong lúc bản thử đang cài. Lệnh xếp từng lỗi theo tệp mà dòng lỗi và stack trace bên dưới nhắc tới. Nếu dòng log có mốc giờ kèm múi giờ, lệnh bỏ những dòng nằm ngoài lần thử. Nếu log nằm chỗ khác, thêm `--log "<tệp hoặc thư mục>"`.

6. **Trả catalog gốc** (khi `status` còn nhắc `Run restore`):

   ```powershell
   python nikke_header_probe.py restore "<thư mục game>"
   ```

7. **Gửi kết quả:** dán output của bước 2 và bước 5 vào PR hoặc issue. Script đã thay thư mục người dùng bằng `~`. Không đính kèm tệp game hay log đầy đủ.

## Đọc kết quả

| Dòng `RESULT` của `status` | Ý nghĩa | Làm gì tiếp |
| --- | --- | --- |
| `failed to open the test catalog` (`rejected`) | Trong lần chạy này, game báo lỗi đúng ở `catalog.ndb` (`CatalogDb.OpenInternal`). Catalog chỉ khác bộ đếm cũng bị từ chối. | Đúng như na-hook đang giả định: giữ cách cài qua `sqlite3.dll` trung gian. |
| `got past its catalog check` (`accepted`) | Log có bước `IntegrityCheck` hoặc đã vào sảnh (`Home`), và không có lỗi nào. Game không từ chối catalog chỉ vì bị sửa. | Trái với giả định của na-hook: báo lại, vì khi đó có thể cài mà không cần thay DLL. |
| `NIKKE failed on a dialogue table / asset index` (`other_error`) | Lỗi nằm ở `.lsc` hoặc `.cat`, là những tệp phép thử không sửa, thường do bản vá cũ để lại. Kết quả này không trả lời được câu hỏi về catalog. | Để game Repair, rồi làm lại phép thử. |
| `not which file it is about` (`unclear`) | Log có Repair hoặc lỗi SQLite nhưng không ghi tệp nào bị lỗi. | Gửi output của `status` kèm vài dòng quanh lỗi. |
| `stops before NIKKE checked its catalogs` (`incomplete`) | Log của lần chạy thử dừng trước bước kiểm tra catalog, ví dụ game bị đóng quá sớm. | Mở game, chờ vào sảnh hoặc tới khi game đòi Repair, rồi chạy lại `status`. |
| `inconclusive` | Catalog thử bị thay mà log không có lỗi (launcher tải lại?). | Làm lại phép thử, gửi kèm output. |
| `No Player.log newer than the test install yet` | Chưa có log của lần mở game sau khi cài thử. | Mở game rồi chạy lại `status`. |
| `restored before NIKKE wrote a log` | Đã `restore` trước khi mở game. | `install` lại để thử. |

## Tùy chọn

- `--state <thư mục>`: nơi giữ bản sao lưu catalog gốc, bản thử và `probe.json` (mặc định `%LOCALAPPDATA%\nikke-header-probe`). Thư mục này không được nằm trong cache của game.
- `--log <tệp hoặc thư mục>`: chỗ đọc `Player.log`.

## Sự cố

- `Close NIKKE and its launcher first`: còn `nikke.exe` hoặc `nikke_launcher.exe` đang chạy.
- `... is not named after the Hash128 of its content`: catalog đang cài không phải bản gốc của game, thường là bản vá na-hook còn sót. Khôi phục bản gốc trước.
- `the installed catalog is not the test catalog ...`: game đã tự sửa hoặc cập nhật catalog. Không cần `restore`.
- Game hỏng mà `restore` từ chối: dùng chức năng Repair của game. Bản gốc vẫn nằm trong `%LOCALAPPDATA%\nikke-header-probe\catalog.original.ndb`.
