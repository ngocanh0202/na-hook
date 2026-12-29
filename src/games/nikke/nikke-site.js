"use strict";
// The NIKKE page: which table or story key belongs to which group, and the names players know.

// [section, name, description, tables]
const TABLES = [
  ["ui", "Nút bấm, menu và thông báo", "Mọi thứ bạn chạm vào ở sảnh, đội hình, cài đặt", ["System"]],
  ["ui", "Hướng dẫn chơi", "Các bước chỉ dẫn cho người mới", ["Tutorial"]],
  ["ui", "Nhiệm vụ", "Nhiệm vụ chính, phụ, hằng ngày, thành tựu", ["MainQuest", "SubQuest", "Trigger", "Dispatch2"]],
  ["ui", "Kỹ năng", "Mô tả kỹ năng của Nikke", ["Skill", "SurfaceSkill"]],
  ["ui", "Vật phẩm và cửa hàng", "Tên, công dụng vật phẩm, gói nạp", ["Item", "InAppShopProduct"]],
  ["ui", "Tên màn và kẻ địch", "Nhãn màn chơi, thông tin Rapture", ["Stage", "Monster"]],
  ["ui", "Tiền đồn và mặt đất", "Công trình, khám phá, chế độ chơi riêng", ["Outpost", "Surface", "EvaSystem", "Lycoris"]],
  ["ui", "Trang phục, nhạc, hình nền", "Mô tả đồ sưu tầm", ["CharacterCostume", "Bgm", "LiveWallpaper"]],
  ["ui", "Huy hiệu và hồ sơ", "Đồ trang trí hồ sơ người chơi", ["Profile"]],
  ["ui", "Tài liệu nhặt được", "Nhật ký, thư từ, bản ghi rải rác trên bản đồ", ["Memorial"]],
  ["ui", "Màn hình sự kiện", "Menu sự kiện, trò chơi nhỏ, truyện tương tác", ["Event"]],
  ["char", "Lời thoại của Nikke", "Câu nói ở sảnh, khi chiến đấu, khi nhận quà", ["Character"]],
  ["char", "Tư vấn", "Các buổi trò chuyện tăng thân thiết", ["Counseling"]],
  ["char", "Truyện riêng từng Nikke", "Mở dần theo độ thân thiết", ["NikkeEpisode"]],
  ["char", "Tin nhắn", "Tin nhắn Nikke gửi cho Chỉ huy", ["SuddenMessage"]],
  ["char", "Chuyện bất chợt", "Mẩu chuyện ngắn ở Tiền đồn", ["SuddenStory"]],
  ["char", "Ngoại truyện", "Các câu chuyện bên lề", ["SideStory"]],
];
const EVENTS = {
  absolute: "ABSOLUTE", acpuhohoholdit: "A.C.P.U.! HO HO HOLD IT!", arkguardian: "ARK GUARDIAN", arkranger: "ARK RANGER",
  beautyfullshot: "BEAUTY FULL SHOT", boomtheghost: "BOOM! THE GHOST!", coinrushshowdown: "COIN RUSH SHOWDOWN", coinsinrush: "COINS IN RUSH",
  footstepwalkrun: "FOOTSTEP, WALK, RUN", goddessfall: "GODDESS FALL", goldencoinrush: "GOLDEN COIN RUSH", icedragonsaga: "ICE DRAGON SAGA",
  lastkingdom: "LAST KINGDOM", marian: "Sự kiện về Marian", neverland: "NEVERLAND", oldtales: "OLD TALES", overzone: "OVER ZONE",
  projectmatis: "PROJECT MATIS", redash: "RED ASH", seayouagain: "SEA, YOU, AGAIN", staranis: "STAR ANIS", terminusticket: "TERMINUS TICKET",
  twoxtwolove: "2X2 LOVE", unbreakablesphere: "UNBREAKABLE SPHERE", wavetoyou: "WAVE TO YOU", alonesurvivor: "ALONE SURVIVOR",
  arcanearchive: "ARCANE ARCHIVE", bitterspice: "BITTER SPICE", blankticket: "BLANK TICKET", bluewaterisland: "BLUEWATER ISLAND",
  boomsday: "BOOMS DAY", bowwowparadise: "BOW-WOW PARADISE", brandnewyear: "BRAND NEW YEAR", bsideidol: "B-SIDE IDOL",
  cherryblossom: "CHERRY BLOSSOM", chocolateplease: "CHOCOLATE, PLEASE!", claymore: "CLAY, MORE!", colorless: "COLORLESS", darkhero: "D.ARK HERO",
  dazzlingcupid: "DAZZLING CUPID", dirtybackyard: "DIRTY BACKYARD", doutsiders: "D-OUTSIDERS", enterheaven: "ENTER HEAVEN", fatalmaid: "FATAL MAID",
  firstaffection: "FIRST AFFECTION", foolburstday: "FOOL BURST DAY", foolmetalpanic: "FOOL METAL PANIC!", forrest: "FOR REST",
  freezeacpu: "FREEZE! A.C.P.U.!", fullfoolday: "FULL FOOL DAY", goldenship: "GOLDEN SHIP", goninjathief: "GO! NINJA THIEF!",
  goodworld: "GOOD WORLD", greatvillainunion: "GREAT VILLAIN UNION", hightechtoy: "HIGHTECH TOY", jinxplayer: "JINX PLAYER",
  juveniledays: "JUVENILE DAYS", killthelord: "KILL THE LORD", liarsend: "LIAR'S END", lifeagain: "LIFE AGAIN", lionheart: "LION HEART",
  littlewitchtrick: "LITTLE WITCH TRICK", lordforjustice: "LORD, FOR JUSTICE", ltk: "L.T.K", maidinvalentine: "MAID IN VALENTINE",
  miraclesnow: "MIRACLE SNOW", mostbeautifulmaid: "MOST BEAUTIFUL MAID", newflavor: "NEW FLAVOR", newyearnewsword: "NEW YEAR, NEW SWORD",
  nocallerid: "NO CALLER ID", nonsensered: "NONSENSE RED", nyanyaparadise: "NYA NYA PARADISE", onemoretime: "ONE MORE TIME",
  outofuniform: "OUT OF UNIFORM", overthehorizon: "OVER THE HORIZON", perfectmaid: "PERFECT MAID",
  phantomthiefvsdetective: "PHANTOM THIEF VS DETECTIVE", queensorder: "QUEEN'S ORDER", romanticvalentine: "ROMANTIC VALENTINE",
  schooloflock: "SCHOOL OF LOCK", secretgarden: "SECRET GARDEN", sineditor: "SIN EDITOR", skyontherock: "SKY ON THE ROCK", trueflavor: "TRUE FLAVOR",
  wisdomspring: "WISDOM SPRING", yesmycommander: "YES, MY COMMANDER",
};
const COLLAB = "Các sự kiện hợp tác với game, anime khác";
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;

function layout() {
  const tables = new Map();
  for (const [section, name, desc, list] of TABLES) for (const table of list) tables.set("Locale_" + table, { section, name, desc });
  const names = section => TABLES.filter(item => item[0] === section).map(([, name, desc]) => [name, desc]);
  const event = name => ({ section: "event", name });
  return {
    sections: [
      { id: "story", title: "Cốt truyện chính", desc: "Mỗi ô là một chương", style: "grid", unit: "Chương", label: "chương cốt truyện chính đã dịch", sort: (a, b) => a.name - b.name },
      { id: "ui", title: "Giao diện", desc: "Những gì bạn thấy khi bấm quanh game", label: "phần giao diện đã dịch", names: names("ui") },
      { id: "char", title: "Chuyện về các Nikke", desc: "Lời thoại, tin nhắn, truyện riêng", label: "phần chuyện về các Nikke đã dịch", stat: false, names: names("char") },
      { id: "event", title: "Truyện sự kiện", desc: "Cốt truyện của từng sự kiện, giữ tên gốc để dễ tìm", label: "truyện sự kiện đã dịch",
        sort: (a, b) => b.d / b.n - a.d / a.n || a.name.localeCompare(b.name) },
    ],
    place(file, locator) {
      const at = locator.indexOf(":"), table = locator.slice(0, at), key = locator.slice(at + 1);
      if (tables.has(table)) return tables.get(table);
      const chapter = table === "Locale_MainScenario" && /^d_main_(\d+)/.exec(key);
      if (chapter) return { section: "story", name: String(Number(chapter[1])) };
      const found = /^event_([a-z]+)/.exec(key)?.[1];
      if (found === "ce" || found === "exnii") return event(COLLAB);
      if (found) return event(own(EVENTS, found === "usphere" ? "unbreakablesphere" : found) || found.toUpperCase());
      if (/^m_main/.test(key)) return tables.get("Locale_SuddenMessage");
      if (/^snowfall/.test(key)) return event("SNOWFALL OASIS");
      if (/^[md]_subquest/.test(key)) return { section: "char", name: "Truyện nhiệm vụ phụ", desc: "Lời thoại khi làm nhiệm vụ phụ" };
      return { section: "char", name: "Mẩu truyện khác", desc: "Lời thoại trong trò chơi nhỏ, tiếng vọng và đoạn lẻ" };
    },
  };
}

/** Page text; {id} = finished groups of that section, {id.n} = all of them. */
const text = {
  ten: "NIKKE",
  moTa: "Bản dịch tiếng Việt do người hâm mộ làm cho NIKKE trên PC: xem phần nào đã dịch, phần nào chưa, và tải bản cài.",
  gioiThieu: "Bản dịch do người hâm mộ làm cho NIKKE trên PC. Đã dịch {story}/{story.n} chương cốt truyện chính, {ui}/{ui.n} phần giao diện và {event}/{event.n} truyện sự kiện. Phần còn lại vẫn là tiếng Anh.",
  mau: "#d5122b", nen: "#1d120c",
  canhBao: [
    { ten: "Tài khoản có thể bị khóa.", noiDung: "NIKKE là game online có chống gian lận, còn bản này thay một file của game. Hãy cân nhắc, và nên thử bằng tài khoản phụ." },
    { noiDung: "Chỉ dùng cho bản PC, không dùng cho điện thoại." },
  ],
  buocCai: [
    { ten: "Thoát game", noiDung: "Đóng cả NIKKE lẫn trình khởi chạy." },
    { ten: "Mở file vừa tải", noiDung: "Đọc cảnh báo rồi bấm đồng ý nếu bạn chấp nhận rủi ro." },
    { ten: "Chọn thư mục game", noiDung: "Chọn thư mục có chứa hai thư mục con tên NIKKE và Unity." },
    { ten: "Để game ở tiếng Anh", noiDung: "Vào cài đặt ngôn ngữ, chọn English. Chữ tiếng Việt sẽ hiện thay chỗ tiếng Anh." },
  ],
  hoiDap: [
    { hoi: "Bản dịch đã được kiểm tra chưa?", dap: "Chưa đầy đủ. Bản dịch do AI làm và tự rà lại, chưa có người duyệt từng câu, và phần mới dịch chưa được xem trong game. Bạn có thể gặp câu sai xưng hô hoặc chữ tràn khung." },
    { hoi: "Game cập nhật xong lại thành tiếng Anh?", dap: "Bản cài chỉ khớp với đúng phiên bản dữ liệu game lúc làm ra nó. Khi game cập nhật, phần bị thay đổi sẽ quay về tiếng Anh cho tới khi có bản cài mới." },
    { hoi: "Gỡ ra thế nào?", dap: "Thoát game, mở lại file cài rồi chọn gỡ. Hãy giữ file đó." },
    { hoi: "Có bản mới thì cập nhật ra sao?", dap: "Thoát game rồi mở file cài mới, nó tự thay bản cũ. Nếu nó báo không thay được thì gỡ bằng đúng file cài cũ trước." },
  ],
  chuSoHuu: "SHIFT UP hay Level Infinite",
};
/** Pictures of the hand-made page, by place. */
const IMAGES = { bia: "dau-trang", "canh-bao": "rapture", story: "cot-truyen", ui: "giao-dien", char: "nhan-vat", event: "su-kien" };

module.exports = { layout, text, IMAGES };
